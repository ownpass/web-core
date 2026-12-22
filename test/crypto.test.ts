import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fromHex, toB64u, toHex, utf8 } from '../src/crypto/encoding.ts';
import { aad, deriveRecovery, deriveRoot, fingerprint, formatRecoveryKey, parseRecoveryKey, unwrapShare, uuidv7, reopenGrant, unwrapGrant, wrapForContact, wrapForRecipient } from '../src/crypto/keys.ts';
import { assertKdf, decrypt, encrypt, initCrypto, x25519PublicKey } from '../src/crypto/primitives.ts';
import { padPayload, parsePayload } from '../src/crypto/payload.ts';

const vectors = JSON.parse(readFileSync(process.env.VECTORS ?? '/test-vectors of ownpass/spec/crypto-v1.json', 'utf8'));
const { input, output } = vectors;
const bytes = (hex: string) => fromHex(hex);
const nonce = (name: string) => bytes(input.nonces[name]);

describe('crypto-spec test vectors', () => {
    it('derives rootKey outputs authKey and kek from the password', async () => {
        await initCrypto();
        const { authKey, kek } = await deriveRoot(input.password, input.kdf);
        expect(toHex(authKey)).toBe(output.authKey);
        expect(toHex(kek)).toBe(output.kek);
    });

    it('derives the recovery keys', async () => {
        const r = await deriveRecovery(bytes(input.recoveryKey));
        expect(toHex(r.recoveryAuthKey)).toBe(output.recoveryAuthKey);
        expect(toHex(r.recoveryKek)).toBe(output.recoveryKek);
    });

    it('wraps the vault key, the item key and the private key', async () => {
        const kek = bytes(output.kek);
        expect(await encrypt(kek, bytes(input.vaultKey), aad.vaultKey(input.accountId), nonce('protectedVaultKey'))).toBe(output.protectedVaultKey);
        expect(await encrypt(bytes(input.vaultKey), bytes(input.itemKey), aad.itemKey(input.accountId, input.itemId), nonce('itemKey'))).toBe(output.itemKey);
        expect(await encrypt(bytes(input.vaultKey), bytes(input.accountSecretKey), aad.privateKey(input.accountId), nonce('accountPrivateKey'))).toBe(output.encryptedPrivateKey);
    });

    it('pads and encrypts the payload', async () => {
        const padded = padPayload(JSON.parse(input.payload));
        expect(padded.length).toBe(output.paddedPayloadBytes);
        expect(await encrypt(bytes(input.itemKey), padded, aad.itemData(input.accountId, input.itemId), nonce('itemData'))).toBe(output.itemData);
        const plain = await decrypt(bytes(input.itemKey), output.itemData, aad.itemData(input.accountId, input.itemId));
        expect(parsePayload(plain).name).toBe('Example');
    });

    it('derives the public key and the fingerprint', async () => {
        const pub = await x25519PublicKey(bytes(input.accountSecretKey));
        expect(toB64u(pub)).toBe(output.accountPublicKey);
        expect(await fingerprint(pub)).toBe(output.accountFingerprint);
    });

    it('wraps a share key that the recipient opens', async () => {
        const recipientPublic = await x25519PublicKey(bytes(input.recipient.secretKey));
        const ownerPublic = await x25519PublicKey(bytes(input.accountSecretKey));
        const wrapped = await wrapForRecipient(bytes(input.itemKey), input.accountId, bytes(input.accountSecretKey), input.recipient.accountId, recipientPublic, input.itemId, nonce('shareKey'));
        expect(wrapped).toBe(output.shareKey);
        const itemKey = await unwrapShare(wrapped, input.accountId, ownerPublic, input.recipient.accountId, bytes(input.recipient.secretKey), input.itemId);
        expect(toHex(itemKey)).toBe(input.itemKey);
    });

    it('wraps the vault key for a trusted contact, who opens it, and so can the owner', async () => {
        const contactPublic = await x25519PublicKey(bytes(input.recipient.secretKey));
        const ownerPublic = await x25519PublicKey(bytes(input.accountSecretKey));
        const wrapped = await wrapForContact(bytes(input.vaultKey), input.accountId, bytes(input.accountSecretKey), input.recipient.accountId, contactPublic, input.grantId, nonce('emergencyKey'));

        const opened = await unwrapGrant(wrapped, input.accountId, ownerPublic, input.recipient.accountId, bytes(input.recipient.secretKey), input.grantId);
        const reopened = await reopenGrant(wrapped, input.accountId, bytes(input.accountSecretKey), input.recipient.accountId, contactPublic, input.grantId);

        expect(wrapped).toBe(output.emergencyKey);
        expect(toHex(opened)).toBe(input.vaultKey);
        expect(toHex(reopened)).toBe(input.vaultKey);
    });

    it('formats and parses the recovery key', async () => {
        expect(await formatRecoveryKey(bytes(input.recoveryKey))).toBe(output.recoveryKeyText);
        expect(toHex(await parseRecoveryKey(output.recoveryKeyText.toLowerCase().replaceAll('-', ' ')))).toBe(input.recoveryKey);
    });
});

describe('safety rules', () => {
    it('refuses a typo in the recovery key', async () => {
        const typo = output.recoveryKeyText.replace('MBQW', 'MBQX');
        await expect(parseRecoveryKey(typo)).rejects.toThrow();
    });

    it('refuses a tampered ciphertext and a wrong AAD', async () => {
        const key = bytes(input.itemKey);
        const sealed = await encrypt(key, utf8('secret'), 'a');
        await expect(decrypt(key, sealed, 'b')).rejects.toThrow();
        await expect(decrypt(key, sealed.slice(0, -2) + 'AA', 'a')).rejects.toThrow();
        await expect(decrypt(key, '2' + sealed.slice(1), 'a')).rejects.toThrow();
    });

    it('refuses KDF settings outside the ranges', () => {
        const ok = input.kdf;
        expect(() => assertKdf(ok)).not.toThrow();
        for (const bad of [{ memoryKiB: 1024 }, { memoryKiB: 999999 }, { iterations: 1 }, { parallelism: 4 }, { version: 2 }, { algorithm: 'argon2i' }, { salt: 'zz' }]) {
            expect(() => assertKdf({ ...ok, ...bad })).toThrow();
        }
    });

    it('makes UUIDv7 ids that sort by time', () => {
        const a = uuidv7(1_700_000_000_000);
        const b = uuidv7(1_700_000_001_000);
        expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(a < b).toBe(true);
    });
});
