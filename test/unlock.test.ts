import { beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../src/api/client.ts';
import type { Account } from '../src/api/types.ts';
import { unlockVault } from '../src/auth/unlock.ts';
import { toB64u } from '../src/crypto/encoding.ts';
import { aad, deriveRoot } from '../src/crypto/keys.ts';
import { encrypt, initCrypto, randomBytes, x25519PublicKey, type Kdf } from '../src/crypto/primitives.ts';

// The cheapest settings the client accepts, to keep the test fast.
const kdf: Kdf = { version: 1, algorithm: 'argon2id', memoryKiB: 19456, iterations: 2, parallelism: 1, salt: '00'.repeat(16) };
const vaultKey = randomBytes(32);
const secretKey = randomBytes(32);
let account: Account;
let api: ApiClient;

beforeAll(async () => {
    await initCrypto();
    const { kek } = await deriveRoot('the right password', kdf);
    account = {
        id: 'me', name: 'Ann', email: 'ann@example.com', role: 'user', status: 'active', mfaEnabled: false,
        publicKey: toB64u(await x25519PublicKey(secretKey)), createdAt: '2026-01-01T00:00:00Z',
    };
    const keys = {
        accountId: 'me', kdf, publicKey: account.publicKey,
        protectedVaultKey: await encrypt(kek, vaultKey, aad.vaultKey('me')),
        encryptedPrivateKey: await encrypt(vaultKey, secretKey, aad.privateKey('me')),
    };
    api = new ApiClient(async () => new Response(JSON.stringify(keys), { status: 200 }));
});

describe('unlockVault', () => {
    it('opens the keys with the right password', async () => {
        const unlocked = await unlockVault(api, account, 'the right password');

        expect(unlocked.vaultKey).toEqual(vaultKey);
        expect(unlocked.secretKey).toEqual(secretKey);
    });

    it('refuses a wrong password', async () => {
        const attempt = unlockVault(api, account, 'not the password');

        await expect(attempt).rejects.toThrow('That password is not right.');
    });
});
