import { beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../src/api/client.ts';
import { LoginFlow, type DeviceStore, type Unlocked } from '../src/auth/login.ts';
import { proveRecoveryKey, resetPassword } from '../src/auth/recovery.ts';
import { rotateVaultKey } from '../src/auth/rotate.ts';
import { lookupInvitation, register, serverInfo } from '../src/auth/register.ts';
import { initCrypto } from '../src/crypto/primitives.ts';
import { Emergency } from '../src/vault/emergency.ts';
import { MemoryPinStore, Pins } from '../src/vault/pins.ts';
import { deriveRoot } from '../src/crypto/keys.ts';
import { toB64u } from '../src/crypto/encoding.ts';
import type { Kdf } from '../src/crypto/primitives.ts';
import { Sharing } from '../src/vault/sharing.ts';
import { Vault, type SeenStore } from '../src/vault/vault.ts';

/**
 * Runs the real client code against a real server. It needs a server with an empty database whose mail log is readable,
 * so it only runs when E2E_API_URL and E2E_MAILPIT_URL are set (see the README).
 */
const url = process.env.E2E_API_URL;
const mailpit = process.env.E2E_MAILPIT_URL ?? '';
const run = url ? describe : describe.skip;

class MemorySeen implements SeenStore {
    data: Record<string, { revision: number; deleted: boolean }> = {};
    load = () => this.data;
    save = (seen: Record<string, { revision: number; deleted: boolean }>) => { this.data = { ...seen }; };
}

class MemoryDevices implements DeviceStore {
    private items = new Map<string, { deviceId: string; token: string }>();
    get = (email: string) => this.items.get(email) ?? null;
    set = (email: string, device: { deviceId: string; token: string }) => void this.items.set(email, device);
    clear = (email: string) => void this.items.delete(email);
}

/** The first capture group of `pattern` in the newest mail to `to` that matches it. */
const lastMail = async (to: string, pattern: RegExp): Promise<string> => {
    const list = await (await fetch(`${mailpit}/api/v1/messages`)).json() as { messages: { ID: string; To: { Address: string }[] }[] };
    for (const message of list.messages.filter((m) => m.To.some((t) => t.Address === to))) {
        const full = await (await fetch(`${mailpit}/api/v1/message/${message.ID}`)).json() as { Text: string };
        const found = full.Text.match(pattern);
        if (found?.[1]) return found[1];
    }

    throw new Error(`No mail to ${to} matching ${pattern}.`);
};

run('against a real server', () => {
    const proof = async (password: string) => toB64u((await deriveRoot(password, (await api.get<{ kdf: Kdf }>('/v1/account/keys')).kdf)).authKey);
    const api = new ApiClient((input, init) => fetch(`${url}${String(input)}`, init));
    const devices = new MemoryDevices();
    const email = `walter-${Date.now()}@example.com`;
    let recoveryKey = '';
    let me: Unlocked;
    const sam = { email: '', token: '' };
    let theirSession: { api: ApiClient; unlocked: Unlocked };

    beforeAll(async () => { await initCrypto(); });

    it('sets up the first account as an administrator', async () => {
        const before = await serverInfo(api);

        recoveryKey = await register(api, email, 'Walter', 'first long password');

        expect(before.setupRequired).toBe(true);
        expect((await serverInfo(api)).setupRequired).toBe(false);
    });

    it('logs in on a new device with the emailed code', async () => {
        const flow = new LoginFlow(api, devices);

        const device = await flow.begin(email, 'first long password');
        const code = await flow.registerDevice('Test browser');
        const done = await flow.activate((code as { deviceId: string }).deviceId, await lastMail(email, /code is ([0-9]{6,8})/i));

        expect(device.kind).toBe('device');
        expect(done.kind).toBe('done');
        expect(done.kind === 'done' && done.unlocked.account.role).toBe('admin');
        if (done.kind === 'done') me = done.unlocked;
        expect(await api.get('/v1/account')).toMatchObject({ email });
    });

    it('logs in again without a code, and refreshes the session', async () => {
        const done = await new LoginFlow(api, devices).begin(email, 'first long password');
        expect(done.kind).toBe('done');
        await expect(api.refresh()).resolves.toBe(true);

        expect(await api.get('/v1/account')).toMatchObject({ email });
    });

    it('stores records encrypted and reads them back on a second device', async () => {
        const first = new Vault(api, me, new MemorySeen());
        await first.loadTypes();

        const made = await first.create('login', 'GitHub', { username: 'walter', password: 'Vq7!mLp2@xRt9#aZ' });
        const second = new Vault(api, me, new MemorySeen());
        const report = await second.sync();

        expect(made.access).toBe('owner');
        expect(report).toEqual({ warnings: [], unreadable: [] });
        expect(second.items.get(made.id)).toMatchObject({ name: 'GitHub', type: 'login', fields: { username: 'walter' } });
        const raw = await api.get<{ records: { data: string }[] }>('/v1/records');
        expect(JSON.stringify(raw)).not.toContain('Vq7!mLp2');
    });

    it('edits a record, keeps fields the type does not know, and keeps both versions on a conflict', async () => {
        const vault = new Vault(api, me, new MemorySeen());
        await vault.sync();
        const original = await vault.create('login', 'Router', { username: 'admin', password: 'one', legacy: 'kept' });
        const stale = { ...original };

        const edited = await vault.update(original, 'Router', { username: 'admin', password: 'two' });
        const lost = await vault.update(stale, 'Router', { username: 'admin', password: 'three' });

        expect(edited.item).toMatchObject({ revision: 2, fields: { password: 'two', legacy: 'kept' } });
        expect(lost.item.fields.password).toBe('two');
        expect(lost.conflictCopy).toMatchObject({ name: 'Router (conflict)', fields: { password: 'three' } });
    });

    it('deletes a record and lets another device learn of it through the change feed', async () => {
        const a = new Vault(api, me, new MemorySeen());
        const b = new Vault(api, me, new MemorySeen());
        const item = await a.create('note', 'Temporary', { text: 'gone soon' });
        await b.sync();

        await a.remove(item);
        const report = await b.sync();

        expect(b.items.has(item.id)).toBe(false);
        expect(report.warnings).toEqual([]);
    });

    it('warns when the server sends back an older revision than this device saw', async () => {
        const vault = new Vault(api, me, new MemorySeen());
        const item = await vault.create('note', 'Rollback', { text: 'v1' });
        await vault.update(item, 'Rollback', { text: 'v2' });
        vault['seen'][item.id] = { revision: 99, deleted: false };
        vault['cursor'] = null;

        const report = await vault.sync();

        expect(report.warnings.join(' ')).toMatch(/older version/);
        expect(vault.items.get(item.id)?.fields.text).toBe('v2');
    });

    it('invites someone and looks the invitation up', async () => {
        const invited = `sam-${Date.now()}@example.com`;
        await api.post('/v1/invitations', { name: 'Sam', email: invited, role: 'user' });
        const token = await lastMail(invited, /invitation=([A-Za-z0-9_-]+)/);
        Object.assign(sam, { email: invited, token });

        expect(await lookupInvitation(api, token)).toMatchObject({ name: 'Sam', role: 'user' });
    });

    it('shares a record with a second account, and takes it away again', async () => {
        const theirApi = new ApiClient((input, init) => fetch(`${url}${String(input)}`, init));
        await register(theirApi, sam.email, 'Sam', 'sams long password', sam.token);
        const flow = new LoginFlow(theirApi, new MemoryDevices());
        await flow.begin(sam.email, 'sams long password');
        const code = await flow.registerDevice('Sam browser');
        const done = await flow.activate((code as { deviceId: string }).deviceId, await lastMail(sam.email, /code is ([0-9]{6,8})/i));
        if (done.kind !== 'done') throw new Error('Sam could not log in');
        theirSession = { api: theirApi, unlocked: done.unlocked };
        const mine = new Vault(api, me, new MemorySeen());
        const theirs = new Vault(theirApi, done.unlocked, new MemorySeen());
        const sharing = new Sharing(api, mine, me.secretKey);
        await sharing.loadDirectory();
        const item = await mine.create('note', 'Shared plan', { text: 'first' });

        const shared = await sharing.share(item, done.unlocked.account.id, 'edit');
        await theirs.sync();
        await theirs.update(theirs.items.get(item.id)!, 'Shared plan', { text: 'changed by Sam' });
        await mine.sync();
        const received = mine.items.get(item.id)!;
        await sharing.revoke(received, [done.unlocked.account.id]);
        const report = await theirs.sync();

        expect(shared.shares).toHaveLength(1);
        expect(received.fields.text).toBe('changed by Sam');
        expect(mine.items.get(item.id)?.shares).toEqual([]);
        expect(theirs.items.has(item.id)).toBe(false);
        expect(report.warnings).toEqual([]);
    });

    it('rotates the vault key, lightly and fully, and keeps every record readable', async () => {
        const vault = new Vault(api, me, new MemorySeen());
        const sharing = new Sharing(api, vault, me.secretKey);
        await sharing.loadDirectory();
        await vault.sync();
        const before = new Map([...vault.items].map(([id, item]) => [id, item.fields]));
        const shared = await vault.create('note', 'Stays shared', { text: 'x' });
        const other = sharing.search('sam');
        await sharing.share(shared, (await other)[0]!.id, 'view');
        const ended = await vault.create('note', 'Once shared', { text: 'y' });
        await sharing.share(ended, (await other)[0]!.id, 'view');
        await sharing.revoke(ended, [(await other)[0]!.id]);
        const oldKey = me.vaultKey.slice();

        await rotateVaultKey(api, me, sharing, { password: 'first long password', recoveryKey, full: false });
        await rotateVaultKey(api, me, sharing, { password: 'first long password', recoveryKey, full: true });
        const after = new Vault(api, me, new MemorySeen());
        const report = await after.sync();

        expect(me.vaultKey).not.toEqual(oldKey);
        expect(report).toEqual({ warnings: [], unreadable: [] });
        expect(after.items.size).toBe(before.size + 2);
        for (const [id, fields] of before) expect(after.items.get(id)?.fields).toEqual(fields);
        expect(after.items.get(shared.id)?.shares).toHaveLength(1);
    });

    it('names a trusted contact who asks for access and is refused, and keeps the grant through a key rotation', async () => {
        const vault = new Vault(api, me, new MemorySeen());
        const sharing = new Sharing(api, vault, me.secretKey);
        await sharing.loadDirectory();
        await vault.sync();
        const mine = new Emergency(api, me, vault.pins);
        const theirs = new Emergency(theirSession.api, theirSession.unlocked, new Pins(new MemoryPinStore()));
        const contact = (await sharing.search('sam'))[0]!;

        const grant = await mine.add(contact, 2, await proof('first long password'));
        await theirs.request(grant.id);
        const requested = (await mine.list()).granted[0]!;
        const early = theirs.open((await theirs.list()).received[0]!);
        await expect(early).rejects.toMatchObject({ code: 'not_released' });
        await mine.refuse(grant.id);
        await rotateVaultKey(api, me, sharing, { password: 'first long password', recoveryKey, full: false });
        const after = (await mine.list()).granted[0]!;

        expect(requested.status).toBe('requested');
        expect(after.status).toBe('ready');
        expect(after.key).not.toBe(requested.key);
    });

    it('recovers the account with the recovery key and a new password', async () => {
        const anonymous = new ApiClient((input, init) => fetch(`${url}${String(input)}`, init));
        const proof = await proveRecoveryKey(anonymous, email, recoveryKey);

        await resetPassword(anonymous, proof, 'second long password');
        const flow = new LoginFlow(anonymous, devices);
        const old = await flow.begin(email, 'first long password').catch((e) => e);
        const fresh = await new LoginFlow(anonymous, devices).begin(email, 'second long password');

        expect(old).toMatchObject({ status: 401 });
        expect(fresh.kind).toBe('done');
    });
});
