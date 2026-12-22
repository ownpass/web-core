import { beforeEach, describe, expect, it } from 'vitest';
import { proveRecoveryKey } from '../src/auth/recovery.ts';
import { rotateVaultKey, type RotateOptions } from '../src/auth/rotate.ts';
import { unlockVault } from '../src/auth/unlock.ts';
import { toB64u } from '../src/crypto/encoding.ts';
import { aad, deriveRecovery, deriveRoot, formatRecoveryKey } from '../src/crypto/keys.ts';
import { encrypt, randomBytes, x25519PublicKey, type Kdf } from '../src/crypto/primitives.ts';
import { Emergency } from '../src/vault/emergency.ts';
import { MemoryPinStore, Pins } from '../src/vault/pins.ts';
import { Sharing } from '../src/vault/sharing.ts';
import type { Item, Vault } from '../src/vault/vault.ts';
import { FakeVaultServer, makeUser, type TestUser } from '../src/testing/fakeVaultServer.ts';

// The cheapest settings the client accepts, to keep the test fast.
const kdf: Kdf = { version: 1, algorithm: 'argon2id', memoryKiB: 19456, iterations: 2, parallelism: 1, salt: '00'.repeat(16) };
const PASSWORD = 'the right password';

let ann: TestUser;
let bob: TestUser;
let server: FakeVaultServer;
let vault: Vault;
let sharing: Sharing;
let item: Item;
let options: RotateOptions;
let oldKey: Uint8Array;

beforeEach(async () => {
    [ann, bob] = await Promise.all([makeUser('ann'), makeUser('bob')]);
    server = new FakeVaultServer([ann, bob]);
    const { account, vaultKey, secretKey } = ann.unlocked;
    const { authKey, kek } = await deriveRoot(PASSWORD, kdf);
    const recovery = randomBytes(32);
    const { recoveryAuthKey, recoveryKek } = await deriveRecovery(recovery);
    server.accounts.set(account.id, {
        authKey: toB64u(authKey),
        recoveryAuthKey: toB64u(recoveryAuthKey),
        recoveryProtectedVaultKey: await encrypt(recoveryKek, vaultKey, aad.recoveryVaultKey(account.id)),
        keys: {
            accountId: account.id, kdf, publicKey: account.publicKey,
            protectedVaultKey: await encrypt(kek, vaultKey, aad.vaultKey(account.id)),
            encryptedPrivateKey: await encrypt(vaultKey, secretKey, aad.privateKey(account.id)),
        },
    });
    oldKey = vaultKey.slice();
    options = { password: PASSWORD, recoveryKey: await formatRecoveryKey(recovery), full: false };

    // The vault and the rotation share one `me`, as in the app.
    vault = server.vault(ann);
    vault['me'].vaultKey = ann.unlocked.vaultKey;
    sharing = new Sharing(server.client(ann), vault, secretKey);
    await sharing.loadDirectory();
    item = await vault.create('note', 'Plan', { text: 'secret' });
    await sharing.share(item, bob.unlocked.account.id, 'view');
});

const rotate = () => rotateVaultKey(server.client(ann), ann.unlocked, sharing, options);
const stored = () => server.records.get(item.id)!;

const trustBob = async () => {
    const { id, publicKey } = bob.unlocked.account;
    await new Emergency(server.client(ann), ann.unlocked, vault.pins).add({ id, publicKey }, 14, 'proof');
};

describe('rotateVaultKey', () => {
    it('wraps the new vault key for a trusted contact', async () => {
        await trustBob();

        await rotate();
        server.grants[0]!.status = 'released';
        const contact = new Emergency(server.client(bob), bob.unlocked, new Pins(new MemoryPinStore()));
        const opened = await contact.open((await contact.list()).received[0]!);

        expect(opened.items.map((i) => i.fields.text)).toEqual(['secret']);
    });

    it('refuses to rotate when the server offers another key for a trusted contact', async () => {
        await trustBob();
        server.forgedKeys.set(bob.unlocked.account.id, toB64u(await x25519PublicKey(randomBytes(32))));
        const grantKey = server.grants[0]!.key;

        const result = rotate();

        await expect(result).rejects.toThrow(/does not match/);
        expect(server.grants[0]!.key).toBe(grantKey);
    });

    it('moves the vault to a new key that the password and the recovery key both open', async () => {
        const data = stored().data;

        await rotate();
        const unlocked = await unlockVault(server.client(ann), ann.unlocked.account, PASSWORD);
        const recovered = await proveRecoveryKey(server.client(ann), ann.unlocked.account.email, options.recoveryKey);
        const report = await vault.sync();

        expect(ann.unlocked.vaultKey).not.toEqual(oldKey);
        expect(unlocked.vaultKey).toEqual(ann.unlocked.vaultKey);
        expect(recovered.vaultKey).toEqual(ann.unlocked.vaultKey);
        expect(stored().data).toBe(data);
        expect(report).toEqual({ warnings: [], unreadable: [] });
        expect(vault.items.get(item.id)?.fields.text).toBe('secret');
    });

    it('gives every record a new item key in a full rotation, which recipients can still open', async () => {
        const data = stored().data;
        options.full = true;

        await rotate();
        const theirs = server.vault(bob);
        await theirs.sync();
        await vault.sync();

        expect(stored().data).not.toBe(data);
        expect(vault.items.get(item.id)?.itemKey).not.toEqual(item.itemKey);
        expect(theirs.items.get(item.id)?.fields.text).toBe('secret');
    });

    it('reads the records again when one changed meanwhile', async () => {
        server.beforeRotate = () => {
            server.beforeRotate = () => {};
            stored().revision++;
        };

        await rotate();

        expect(server.log.filter((l) => l === 'POST /v1/account/rotate-keys')).toHaveLength(2);
        expect(ann.unlocked.vaultKey).not.toEqual(oldKey);
    });

    it.each([
        ['password', { password: 'not the password' }, /password is not right/],
        ['recovery key', { recoveryKey: 'AAAA' }, /./],
    ])('changes nothing with a wrong %s', async (_name, wrong, message) => {
        Object.assign(options, wrong);

        const attempt = rotate();

        await expect(attempt).rejects.toThrow(message);
        expect(server.log).not.toContain('POST /v1/account/rotate-keys');
        expect(ann.unlocked.vaultKey).toEqual(oldKey);
    });

    it('takes the new key when only the answer got lost', async () => {
        server.loseRotation = 'after';

        await rotate();

        expect(ann.unlocked.vaultKey).not.toEqual(oldKey);
    });

    it('keeps the old key when the request never arrived', async () => {
        server.loseRotation = 'before';

        const attempt = rotate();

        await expect(attempt).rejects.toThrow('Failed to fetch');
        expect(ann.unlocked.vaultKey).toEqual(oldKey);
    });
});
