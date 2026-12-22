import { ApiError, type ApiClient } from '../api/client.ts';
import type { Unlocked } from '../auth/login.ts';
import { fromB64u, toB64u } from '../crypto/encoding.ts';
import { aad, reopenGrant, unwrapGrant, uuidv7, wrapForContact } from '../crypto/keys.ts';
import { parsePayload } from '../crypto/payload.ts';
import { decrypt } from '../crypto/primitives.ts';
import type { Pins } from './pins.ts';
import { GROUP_TYPE, type Item } from './vault.ts';

export interface GrantPerson {
    id: string;
    name: string;
    email: string;
    publicKey: string;
}

export interface Grant {
    id: string;
    owner: GrantPerson;
    contact: GrantPerson;
    waitDays: number;
    status: 'ready' | 'requested' | 'released';
    requestedAt: string | null;
    availableAt: string | null;
    createdAt: string;
    /** The wrapped vault key, only on grants the account gave. */
    key?: string;
}

export interface Grants {
    granted: Grant[];
    received: Grant[];
}

export const DEFAULT_WAIT_DAYS = 14;
export const MAX_WAIT_DAYS = 90;
export const MAX_CONTACTS = 5;

/** Someone else's vault, opened for reading. It only exists in memory. */
export interface EmergencyVault {
    items: Item[];
    /** Records that could not be decrypted. */
    unreadable: number;
}

interface VaultPage {
    ownerId: string;
    ownerPublicKey: string;
    key: string;
    records: { id: string; revision: number; key: string; data: string; updatedAt: string }[];
    next: string | null;
}

/** Wraps a new vault key for every trusted contact, for a key rotation (crypto-spec 7.10.4). */
export async function rewrapGrants(api: ApiClient, keys: { accountId: string; secretKey: Uint8Array; oldKey: Uint8Array; newKey: Uint8Array }): Promise<{ id: string; key: string }[]> {
    let granted: Grant[];
    try {
        ({ granted } = await api.get<Grants>('/v1/emergency-access'));
    } catch (error) {
        // A server from before emergency access has no grants to keep.
        if (error instanceof ApiError && error.status === 404) return [];
        throw error;
    }

    return Promise.all(granted.map(async (grant) => {
        const contactKey = fromB64u(grant.contact.publicKey);
        // Only the key the grant was made for opens it: a server cannot slip in another one.
        const old = await reopenGrant(grant.key ?? '', keys.accountId, keys.secretKey, grant.contact.id, contactKey, grant.id).catch(() => null);
        if (old === null || toB64u(old) !== toB64u(keys.oldKey)) {
            throw new Error(`The key of your trusted contact ${grant.contact.name} does not match. Remove them as a contact before you change the vault key.`);
        }

        return { id: grant.id, key: await wrapForContact(keys.newKey, keys.accountId, keys.secretKey, grant.contact.id, contactKey, grant.id) };
    }));
}

/** Trusted contacts: naming them, asking for access, and reading a vault once it is released (crypto-spec 7.10). */
export class Emergency {
    constructor(private readonly api: ApiClient, private readonly me: Unlocked, private readonly pins: Pins) {}

    list(): Promise<Grants> {
        return this.api.get<Grants>('/v1/emergency-access');
    }

    /**
     * Gives a person access after the waiting period. Call it only after the owner compared the person's fingerprint
     * out of band: this key opens everything.
     */
    async add(person: { id: string; publicKey: string }, waitDays: number, currentAuthKey: string): Promise<Grant> {
        this.pins.check(person.id, person.publicKey);
        this.pins.verify(person.id);
        const id = uuidv7();
        const key = await wrapForContact(this.me.vaultKey, this.me.account.id, this.me.secretKey, person.id, fromB64u(person.publicKey), id);

        return this.api.post<Grant>('/v1/emergency-access', { currentAuthKey, id, contactId: person.id, waitDays, key });
    }

    async setWaitDays(grantId: string, waitDays: number, currentAuthKey: string): Promise<void> {
        await this.api.send('PATCH', `/v1/emergency-access/${grantId}`, { body: { currentAuthKey, waitDays } });
    }

    async remove(grantId: string): Promise<void> {
        await this.api.send('DELETE', `/v1/emergency-access/${grantId}`);
    }

    /** The contact asks for access. */
    async request(grantId: string): Promise<void> {
        await this.api.post(`/v1/emergency-access/${grantId}/request`);
    }

    /** The contact withdraws the request. */
    async cancel(grantId: string): Promise<void> {
        await this.api.post(`/v1/emergency-access/${grantId}/cancel`);
    }

    /** The owner says no, or takes access back. */
    async refuse(grantId: string): Promise<void> {
        await this.api.post(`/v1/emergency-access/${grantId}/refuse`);
    }

    /** Reads the whole vault of an owner whose waiting period is over. Nothing in it can be changed. */
    async open(grant: Grant): Promise<EmergencyVault> {
        const result: EmergencyVault = { items: [], unreadable: 0 };
        let vaultKey: Uint8Array | null = null;
        let after: string | null = null;
        try {
            do {
                const page: VaultPage = await this.api.get(`/v1/emergency-access/${grant.id}/vault`, { query: { limit: '100', ...(after ? { after } : {}) } });
                if (vaultKey === null) {
                    this.pins.check(page.ownerId, page.ownerPublicKey);
                    vaultKey = await unwrapGrant(page.key, page.ownerId, fromB64u(page.ownerPublicKey), this.me.account.id, this.me.secretKey, grant.id);
                }
                for (const record of page.records) {
                    try {
                        const item = await this.read(record, page.ownerId, vaultKey);
                        if (item.type !== GROUP_TYPE) result.items.push(item);
                    } catch {
                        result.unreadable++;
                    }
                }
                after = page.next;
            } while (after);
        } finally {
            vaultKey?.fill(0);
        }
        result.items.sort((a, b) => a.name.localeCompare(b.name));

        return result;
    }

    private async read(record: VaultPage['records'][number], ownerId: string, vaultKey: Uint8Array): Promise<Item> {
        const itemKey = await decrypt(vaultKey, record.key, aad.itemKey(ownerId, record.id));
        const { v: _v, type, name, fields, ...extra } = parsePayload(await decrypt(itemKey, record.data, aad.itemData(ownerId, record.id)));
        itemKey.fill(0);

        return {
            id: record.id, ownerId, revision: record.revision, access: 'view', type, name,
            fields: Object.fromEntries(Object.entries(fields).filter(([, value]) => typeof value === 'string')) as Record<string, string>,
            extra, shares: [], createdAt: record.updatedAt, updatedAt: record.updatedAt, itemKey,
        };
    }
}
