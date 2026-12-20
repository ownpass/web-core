import { beforeEach, describe, expect, it } from 'vitest';
import { ApiClient, ApiError } from '../src/api/client.ts';
import { LoginFlow, type DeviceStore } from '../src/auth/login.ts';
import { proveRecoveryKey, resetPassword } from '../src/auth/recovery.ts';
import { register } from '../src/auth/register.ts';
import { toHex } from '../src/crypto/encoding.ts';
import { initCrypto } from '../src/crypto/primitives.ts';
import { FakeServer } from '../src/testing/fakeServer.ts';

class MemoryDevices implements DeviceStore {
    private items = new Map<string, { deviceId: string; token: string }>();
    get = (email: string) => this.items.get(email) ?? null;
    set = (email: string, device: { deviceId: string; token: string }) => void this.items.set(email, device);
    clear = (email: string) => void this.items.delete(email);
}

let server: FakeServer;
let api: ApiClient;
let devices: MemoryDevices;

beforeEach(async () => {
    await initCrypto();
    server = new FakeServer();
    api = new ApiClient(server.fetch);
    devices = new MemoryDevices();
});

describe('registration and login', () => {
    it('logs in on a new device, then on a known one without a code', async () => {
        const recoveryKey = await register(api, 'Ann@Example.com', 'Ann', 'correct horse battery', undefined);
        const first = new LoginFlow(api, devices);

        const needsDevice = await first.begin('ann@example.com', 'correct horse battery');
        const needsCode = await first.registerDevice('My laptop');
        const done = await first.activate((needsCode as { deviceId: string }).deviceId, '4242');
        const again = await new LoginFlow(api, devices).begin('ann@example.com', 'correct horse battery');

        expect(recoveryKey).toMatch(/^([A-Z2-7]{4}-)+[A-Z2-7]{1,4}$/);
        expect(needsDevice).toEqual({ kind: 'device', knownDeviceId: null });
        expect(needsCode.kind).toBe('code');
        expect(done.kind).toBe('done');
        expect(again.kind).toBe('done');
        expect(done.kind === 'done' && done.unlocked.vaultKey.length).toBe(32);
        expect(again.kind === 'done' && toHex(again.unlocked.secretKey)).toBe(done.kind === 'done' ? toHex(done.unlocked.secretKey) : '');
    });

    it('asks for the second factor after the device', async () => {
        await register(api, 'bob@example.com', 'Bob', 'a long password');
        server.enableMfa('bob@example.com');
        const flow = new LoginFlow(api, devices);
        await flow.begin('bob@example.com', 'a long password');
        const code = await flow.registerDevice('Phone');

        const mfa = await flow.activate((code as { deviceId: string }).deviceId, '4242');
        const done = await flow.verifyMfa('123456');

        expect(mfa).toEqual({ kind: 'mfa' });
        expect(done.kind).toBe('done');
    });

    it('refuses a wrong password and a wrong code', async () => {
        await register(api, 'cy@example.com', 'Cy', 'a long password');
        const flow = new LoginFlow(api, devices);

        const wrongPassword = flow.begin('cy@example.com', 'not the password').catch((e) => e);
        await flow.begin('cy@example.com', 'a long password');
        const code = await flow.registerDevice('Tablet');
        const wrongCode = flow.activate((code as { deviceId: string }).deviceId, '0000').catch((e) => e);

        expect(await wrongPassword).toMatchObject({ status: 401, code: 'invalid_credentials' });
        expect(await wrongCode).toBeInstanceOf(ApiError);
    });

    it('refuses key derivation settings outside the allowed range', async () => {
        const weak = new ApiClient(async () => new Response(JSON.stringify({ kdf: { version: 1, algorithm: 'argon2id', memoryKiB: 8, iterations: 1, parallelism: 1, salt: '00'.repeat(16) } }), { status: 200 }));

        const attempt = new LoginFlow(weak, devices).begin('x@example.com', 'whatever long').catch((e) => e);

        expect((await attempt).message).toMatch(/not allowed/);
    });
});

describe('recovery', () => {
    it('sets a new password around the same vault key', async () => {
        const recoveryKey = await register(api, 'dee@example.com', 'Dee', 'old password here');
        const flow = new LoginFlow(api, devices);
        await flow.begin('dee@example.com', 'old password here');
        const code = await flow.registerDevice('Desk');
        const before = await flow.activate((code as { deviceId: string }).deviceId, '4242');

        const proof = await proveRecoveryKey(api, 'dee@example.com', recoveryKey.toLowerCase().replaceAll('-', ' '));

        expect(before.kind === 'done' && toHex(proof.vaultKey)).toBe(before.kind === 'done' ? toHex(before.unlocked.vaultKey) : '');
        await expect(resetPassword(api, proof, 'brand new password')).resolves.toBeUndefined();
    });

    it('rejects a recovery key with a typing mistake before asking the server', async () => {
        const recoveryKey = await register(api, 'eve@example.com', 'Eve', 'some long password');
        const calls = server.log.length;
        const typo = recoveryKey.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'));

        const attempt = proveRecoveryKey(api, 'eve@example.com', typo).catch((e) => e);

        expect((await attempt).message).toMatch(/typing mistake/);
        expect(server.log.length).toBe(calls);
    });
});

describe('ApiClient', () => {
    it('refreshes an expired access token once for concurrent calls', async () => {
        api.setSession({ accessToken: 'stale'.padEnd(40, 's'), accessTokenExpiresAt: '', refreshToken: 'refresh'.padEnd(40, '0'), refreshTokenExpiresAt: '' });

        const [a, b] = await Promise.all([api.get('/v1/account'), api.get('/v1/account')]);

        expect(a).toEqual({ ok: true });
        expect(b).toEqual({ ok: true });
        expect(server.refreshes).toBe(1);
    });

    it('reports a lost session when the refresh token is refused', async () => {
        let lost = 0;
        api.onSessionLost = () => { lost++; };
        api.setSession({ accessToken: 'stale'.padEnd(40, 's'), accessTokenExpiresAt: '', refreshToken: 'wrong', refreshTokenExpiresAt: '' });

        const attempt = api.get('/v1/account').catch((e) => e);

        expect(await attempt).toMatchObject({ status: 401 });
        expect(lost).toBe(1);
        expect(api.signedIn).toBe(false);
    });
});
