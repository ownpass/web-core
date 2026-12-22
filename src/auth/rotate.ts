import { ApiError, type ApiClient } from '../api/client.ts';
import type { AccountKeys } from '../api/types.ts';
import { toB64u } from '../crypto/encoding.ts';
import { aad, deriveRecovery, deriveRoot, parseRecoveryKey } from '../crypto/keys.ts';
import { assertKdf, decrypt, encrypt, initCrypto, randomBytes } from '../crypto/primitives.ts';
import { rewrapGrants } from '../vault/emergency.ts';
import type { Sharing } from '../vault/sharing.ts';
import type { ApiRecord } from '../vault/vault.ts';
import { openKeys, type Unlocked } from './login.ts';
import { proveRecoveryKey } from './recovery.ts';

export interface RotateOptions {
    password: string;
    /** The new vault key has to be stored under it too, and the client does not keep it. */
    recoveryKey: string;
    /** Also give every record a new item key and encrypt it again (a full rotation). */
    full: boolean;
}

/** The server may or may not have the new key. Nothing may be written until the vault was opened again. */
export class RotationUncertainError extends Error {
    constructor() {
        super('The connection broke while changing the vault key. Unlock again before you change anything.');
    }
}

const ATTEMPTS = 3;

/** Every record we own, as it is on the server now. */
async function ownRecords(api: ApiClient): Promise<ApiRecord[]> {
    const records = new Map<string, ApiRecord>();
    let since: string | null = null;
    let more = true;
    while (more) {
        const page: { records: ApiRecord[]; cursor: string; hasMore: boolean } = await api.get('/v1/records', {
            query: { limit: '200', ...(since ? { since } : {}) },
        });
        for (const record of page.records) records.set(record.id, record);
        since = page.cursor;
        more = page.hasMore;
    }

    return [...records.values()].filter((r) => r.keyType === 'vault' && r.deletedAt === null);
}

async function rewrap(sharing: Sharing, record: ApiRecord, oldKey: Uint8Array, newKey: Uint8Array, full: boolean) {
    const keyAad = aad.itemKey(record.ownerId, record.id);
    const dataAad = aad.itemData(record.ownerId, record.id);
    const itemKey = await decrypt(oldKey, record.key ?? '', keyAad);
    const base = { id: record.id, expectedRevision: record.revision };
    if (!full) return { ...base, key: await encrypt(newKey, itemKey, keyAad) };

    const next = randomBytes(32);
    // The plain bytes are encrypted again as they are, so nothing in the payload can get lost.
    const data = await encrypt(next, await decrypt(itemKey, record.data ?? '', dataAad), dataAad);

    return { ...base, key: await encrypt(newKey, next, keyAad), data, shares: await sharing.shareKeys(record.id, record.shares ?? [], next) };
}

/**
 * Replaces the vault key (crypto-spec 9) in one request. On success `me.vaultKey` holds the new key, and the server
 * has ended every other session.
 */
export async function rotateVaultKey(api: ApiClient, me: Unlocked, sharing: Sharing, options: RotateOptions): Promise<void> {
    await initCrypto();
    // Copies: the vault may lock, and wipe its keys, while this runs.
    const oldKey = me.vaultKey.slice();
    const secretKey = me.secretKey.slice();

    const keys = await api.get<AccountKeys>('/v1/account/keys');
    assertKdf(keys.kdf);
    const { authKey, kek } = await deriveRoot(options.password, keys.kdf);
    await openKeys(kek, keys, me.account).catch(() => {
        throw new Error('That password is not right.');
    });

    const recovery = await proveRecoveryKey(api, me.account.email, options.recoveryKey).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 401) throw new Error('That recovery key is not right.');
        throw error;
    });
    if (toB64u(recovery.vaultKey) !== toB64u(oldKey)) throw new Error('That recovery key does not open this vault.');
    const { recoveryKek } = await deriveRecovery(await parseRecoveryKey(options.recoveryKey));

    const newKey = randomBytes(32);
    const accountId = me.account.id;
    const account = {
        currentAuthKey: toB64u(authKey),
        protectedVaultKey: await encrypt(kek, newKey, aad.vaultKey(accountId)),
        recoveryProtectedVaultKey: await encrypt(recoveryKek, newKey, aad.recoveryVaultKey(accountId)),
        encryptedPrivateKey: await encrypt(newKey, secretKey, aad.privateKey(accountId)),
    };
    if (options.full) await sharing.loadDirectory();

    for (let attempt = 1; ; attempt++) {
        const emergencyGrants = await rewrapGrants(api, { accountId, secretKey, oldKey, newKey });
        const records = [];
        for (const record of await ownRecords(api)) records.push(await rewrap(sharing, record, oldKey, newKey, options.full));
        try {
            await api.post('/v1/account/rotate-keys', { ...account, records, ...(emergencyGrants.length ? { emergencyGrants } : {}) });
            break;
        } catch (error) {
            if (error instanceof ApiError && error.status < 500) {
                if ((error.code === 'revision_conflict' || error.code === 'grants_mismatch') && attempt < ATTEMPTS) continue;
                throw error;
            }
            // No clear answer. Ask which key the server has now.
            const now = await api.get<AccountKeys>('/v1/account/keys').catch(() => null);
            if (now?.protectedVaultKey === account.protectedVaultKey) break;
            if (now?.protectedVaultKey === keys.protectedVaultKey) throw error;
            throw new RotationUncertainError();
        }
    }

    // A vault that locked meanwhile stays wiped.
    if (me.vaultKey.some((b) => b !== 0)) me.vaultKey.set(newKey);
}
