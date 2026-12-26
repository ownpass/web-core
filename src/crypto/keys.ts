import { concat, fromB64u, fromBase32, fromHex, toB64u, toBase32, toHex, utf8 } from './encoding.ts';
import { argon2id, decrypt, encrypt, hkdf, randomBytes, sha256, x25519, x25519PublicKey, type Kdf } from './primitives.ts';

export interface RootKeys {
    authKey: Uint8Array;
    kek: Uint8Array;
}

/** The two keys that come out of a master password (crypto-spec 5.2). */
export async function deriveRoot(password: string, kdf: Kdf): Promise<RootKeys> {
    const rootKey = await argon2id(password, kdf);

    return { authKey: await hkdf(rootKey, 'ownpass/v1/auth'), kek: await hkdf(rootKey, 'ownpass/v1/kek') };
}

export const defaultKdf = (): Kdf => ({
    version: 1, algorithm: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1, salt: toHex(randomBytes(16)),
});

/** A UUIDv7: a millisecond timestamp followed by random bits. */
export function uuidv7(now = Date.now()): string {
    const b = randomBytes(16);
    const ts = BigInt(now);
    for (let i = 0; i < 6; i++) b[i] = Number((ts >> BigInt(8 * (5 - i))) & 0xffn);
    b[6] = ((b[6] ?? 0) & 0x0f) | 0x70;
    b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
    const h = toHex(b);

    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const aad = {
    vaultKey: (accountId: string) => `ownpass/v1/vault-key:${accountId}`,
    recoveryVaultKey: (accountId: string) => `ownpass/v1/recovery-vault-key:${accountId}`,
    folders: (accountId: string) => `ownpass/v1/folders:${accountId}`,
    privateKey: (accountId: string) => `ownpass/v1/account-private-key:${accountId}`,
    itemKey: (ownerId: string, recordId: string) => `ownpass/v1/item-key:${ownerId}:${recordId}`,
    itemData: (ownerId: string, recordId: string) => `ownpass/v1/item-data:${ownerId}:${recordId}`,
    shareKey: (ownerId: string, recipientId: string, recordId: string) => `ownpass/v1/share-key:${ownerId}:${recipientId}:${recordId}`,
    emergencyKey: (ownerId: string, contactId: string, grantId: string) => `ownpass/v1/emergency-key:${ownerId}:${contactId}:${grantId}`,
};

// ---- Recovery key (crypto-spec 5.6)

export interface RecoveryMaterial {
    recoveryAuthKey: Uint8Array;
    recoveryKek: Uint8Array;
}

export async function deriveRecovery(recoveryKey: Uint8Array): Promise<RecoveryMaterial> {
    return { recoveryAuthKey: await hkdf(recoveryKey, 'ownpass/v1/recovery-auth'), recoveryKek: await hkdf(recoveryKey, 'ownpass/v1/recovery-kek') };
}

/** The 32 key bytes and a 2 byte checksum, as base32 in groups of four. */
export async function formatRecoveryKey(recoveryKey: Uint8Array): Promise<string> {
    const digest = await sha256(recoveryKey);

    return (toBase32(concat(recoveryKey, digest.slice(0, 2))).match(/.{1,4}/g) ?? []).join('-');
}

/** Case and dashes and spaces do not matter. A typo fails the checksum. */
export async function parseRecoveryKey(text: string): Promise<Uint8Array> {
    const bytes = fromBase32(text.toUpperCase().replace(/[-\s]/g, ''), 34);
    const key = bytes.slice(0, 32);
    const digest = await sha256(key);
    if (digest[0] !== bytes[32] || digest[1] !== bytes[33]) throw new Error('That recovery key has a typing mistake.');

    return key;
}

// ---- Registration (crypto-spec 5.2)

export interface NewAccount {
    body: Record<string, unknown>;
    recoveryKeyText: string;
    vaultKey: Uint8Array;
}

export async function createAccount(email: string, name: string, password: string, invitationToken?: string): Promise<NewAccount> {
    const accountId = uuidv7();
    const kdf = defaultKdf();
    const { authKey, kek } = await deriveRoot(password, kdf);
    const vaultKey = randomBytes(32);
    const secretKey = randomBytes(32);
    const recoveryKey = randomBytes(32);
    const { recoveryAuthKey, recoveryKek } = await deriveRecovery(recoveryKey);

    const body: Record<string, unknown> = {
        accountId, email, name, kdf,
        authKey: toB64u(authKey),
        protectedVaultKey: await encrypt(kek, vaultKey, aad.vaultKey(accountId)),
        publicKey: toB64u(await x25519PublicKey(secretKey)),
        encryptedPrivateKey: await encrypt(vaultKey, secretKey, aad.privateKey(accountId)),
        recoveryAuthKey: toB64u(recoveryAuthKey),
        recoveryProtectedVaultKey: await encrypt(recoveryKek, vaultKey, aad.recoveryVaultKey(accountId)),
    };
    if (invitationToken) body.invitationToken = invitationToken;

    return { body, recoveryKeyText: await formatRecoveryKey(recoveryKey), vaultKey };
}

/** What a new password changes: kdf, authKey and the re-wrapped vault key (crypto-spec 5.5). */
export async function passwordChange(accountId: string, vaultKey: Uint8Array, newPassword: string) {
    const kdf = defaultKdf();
    const { authKey, kek } = await deriveRoot(newPassword, kdf);

    return { kdf, authKey: toB64u(authKey), protectedVaultKey: await encrypt(kek, vaultKey, aad.vaultKey(accountId)) };
}

/** A fresh recovery key for a vault key that is already unlocked (crypto-spec 5.6, regeneration). */
export async function newRecoveryKey(accountId: string, vaultKey: Uint8Array) {
    const recoveryKey = randomBytes(32);
    const { recoveryAuthKey, recoveryKek } = await deriveRecovery(recoveryKey);

    return {
        recoveryAuthKey: toB64u(recoveryAuthKey),
        recoveryProtectedVaultKey: await encrypt(recoveryKek, vaultKey, aad.recoveryVaultKey(accountId)),
        recoveryKeyText: await formatRecoveryKey(recoveryKey),
    };
}

// ---- Sharing (crypto-spec 7.8)

/** Eight groups of four hex digits that people compare out of band. */
export async function fingerprint(publicKey: Uint8Array): Promise<string> {
    const digest = await sha256(concat(utf8('ownpass/v1/fingerprint'), publicKey));

    return (toHex(digest.slice(0, 16)).match(/.{4}/g) ?? []).join('-');
}

async function shareWrapKey(secretKey: Uint8Array, otherPublic: Uint8Array, ownerId: string, recipientId: string, recordId: string, ownerPublic: Uint8Array, recipientPublic: Uint8Array) {
    const shared = await x25519(secretKey, otherPublic);

    return hkdf(shared, `ownpass/v1/share:${ownerId}:${recipientId}:${recordId}:${toHex(ownerPublic)}:${toHex(recipientPublic)}`);
}

/** The owner wraps itemKey for a recipient. */
export async function wrapForRecipient(itemKey: Uint8Array, ownerId: string, ownerSecret: Uint8Array, recipientId: string, recipientPublic: Uint8Array, recordId: string, nonce?: Uint8Array): Promise<string> {
    const ownerPublic = await x25519PublicKey(ownerSecret);
    const wrap = await shareWrapKey(ownerSecret, recipientPublic, ownerId, recipientId, recordId, ownerPublic, recipientPublic);

    return encrypt(wrap, itemKey, aad.shareKey(ownerId, recipientId, recordId), nonce);
}

/** The recipient unwraps the share key the owner made. */
export async function unwrapShare(shareKey: string, ownerId: string, ownerPublic: Uint8Array, recipientId: string, recipientSecret: Uint8Array, recordId: string): Promise<Uint8Array> {
    const recipientPublic = await x25519PublicKey(recipientSecret);
    const wrap = await shareWrapKey(recipientSecret, ownerPublic, ownerId, recipientId, recordId, ownerPublic, recipientPublic);

    return decrypt(wrap, shareKey, aad.shareKey(ownerId, recipientId, recordId));
}

// ---- Emergency access (crypto-spec 7.10)

async function emergencyWrapKey(secretKey: Uint8Array, otherPublic: Uint8Array, ownerId: string, contactId: string, grantId: string, ownerPublic: Uint8Array, contactPublic: Uint8Array) {
    const shared = await x25519(secretKey, otherPublic);

    return hkdf(shared, `ownpass/v1/emergency:${ownerId}:${contactId}:${grantId}:${toHex(ownerPublic)}:${toHex(contactPublic)}`);
}

/** The owner wraps their vault key for a trusted contact. */
export async function wrapForContact(vaultKey: Uint8Array, ownerId: string, ownerSecret: Uint8Array, contactId: string, contactPublic: Uint8Array, grantId: string, nonce?: Uint8Array): Promise<string> {
    const wrap = await emergencyWrapKey(ownerSecret, contactPublic, ownerId, contactId, grantId, await x25519PublicKey(ownerSecret), contactPublic);

    return encrypt(wrap, vaultKey, aad.emergencyKey(ownerId, contactId, grantId), nonce);
}

/** The owner opens a grant again, which only works with the contact's key it was made for. */
export async function reopenGrant(grantKey: string, ownerId: string, ownerSecret: Uint8Array, contactId: string, contactPublic: Uint8Array, grantId: string): Promise<Uint8Array> {
    const wrap = await emergencyWrapKey(ownerSecret, contactPublic, ownerId, contactId, grantId, await x25519PublicKey(ownerSecret), contactPublic);

    return decrypt(wrap, grantKey, aad.emergencyKey(ownerId, contactId, grantId));
}

/** The contact unwraps the owner's vault key. */
export async function unwrapGrant(grantKey: string, ownerId: string, ownerPublic: Uint8Array, contactId: string, contactSecret: Uint8Array, grantId: string): Promise<Uint8Array> {
    const wrap = await emergencyWrapKey(contactSecret, ownerPublic, ownerId, contactId, grantId, ownerPublic, await x25519PublicKey(contactSecret));

    return decrypt(wrap, grantKey, aad.emergencyKey(ownerId, contactId, grantId));
}

export { fromB64u, fromHex };
