import type { ApiClient } from '../api/client.ts';
import { fromB64u } from '../crypto/encoding.ts';
import { wrapForRecipient } from '../crypto/keys.ts';
import { fingerprintOf, PinChangedError, type PinState } from './pins.ts';
import type { Item, Vault } from './vault.ts';

export interface DirectoryEntry {
    id: string;
    name: string;
    email: string;
    publicKey: string;
}

/** Someone on the server, with what this device knows about their key. */
export interface Person extends DirectoryEntry {
    fingerprint: string;
    state: PinState;
}

type Access = 'view' | 'edit';

/** Everything the owner of a record does with other accounts: find them, check their keys, share, change, revoke. */
export class Sharing {
    private directory = new Map<string, DirectoryEntry>();

    constructor(private readonly api: ApiClient, private readonly vault: Vault, private readonly secretKey: Uint8Array) {}

    /** All active accounts. A self-hosted server is small, and the client needs every key to rotate a record. */
    async loadDirectory(): Promise<void> {
        let cursor: string | null = null;
        const all = new Map<string, DirectoryEntry>();
        do {
            const page: { items: DirectoryEntry[]; nextCursor?: string | null } = await this.api.get('/v1/directory', { query: { limit: '100', ...(cursor ? { cursor } : {}) } });
            for (const entry of page.items) all.set(entry.id, entry);
            cursor = page.nextCursor ?? null;
        } while (cursor);
        this.directory = all;
    }

    /** A name for an account id, or null when the account is not in the directory (deactivated, for one). */
    nameOf(accountId: string): string | null {
        return this.directory.get(accountId)?.name ?? null;
    }

    contactOf(accountId: string): { name: string; email: string } | null {
        const entry = this.directory.get(accountId);

        return entry ? { name: entry.name, email: entry.email } : null;
    }

    async person(entry: DirectoryEntry): Promise<Person> {
        return { ...entry, fingerprint: await fingerprintOf(entry.publicKey), state: this.vault.pins.state(entry.id, entry.publicKey) };
    }

    /** Accounts other than our own, matching a name or address. Only the first words of a query matter to the server. */
    async search(query: string): Promise<Person[]> {
        const needle = query.trim().toLowerCase();
        const found = [...this.directory.values()].filter((e) => e.id !== this.vault.accountId
            && (needle === '' || `${e.name} ${e.email}`.toLowerCase().includes(needle)));

        return Promise.all(found.sort((a, b) => a.name.localeCompare(b.name)).map((e) => this.person(e)));
    }

    /** Everyone an item is shared with that the directory knows. */
    async recipients(item: Item): Promise<(Person & { access: Access })[]> {
        const out: (Person & { access: Access })[] = [];
        for (const share of item.shares) {
            const entry = this.directory.get(share.recipientId);
            if (entry) out.push({ ...(await this.person(entry)), access: share.access });
        }

        return out;
    }

    private entry(accountId: string): DirectoryEntry {
        const entry = this.directory.get(accountId);
        if (!entry) throw new Error('This account is not on the server any more.');

        return entry;
    }

    /** Refuses a key that differs from the pin, and pins one that is new (trust on first use). */
    private trusted(entry: DirectoryEntry): void {
        this.vault.pins.check(entry.id, entry.publicKey);
    }

    private wrap(recordId: string, entry: DirectoryEntry, itemKey: Uint8Array): Promise<string> {
        return wrapForRecipient(itemKey, this.vault.accountId, this.secretKey, entry.id, fromB64u(entry.publicKey), recordId);
    }

    async share(item: Item, accountId: string, access: Access): Promise<Item> {
        if (item.ownerId !== this.vault.accountId) throw new Error('Only the owner can share an item.');
        const entry = this.entry(accountId);
        this.trusted(entry);
        const share = await this.api.post<{ recipientId: string; access: Access; createdAt: string }>(`/v1/records/${item.id}/shares`, {
            recipientId: accountId, access, key: await this.wrap(item.id, entry, item.itemKey),
        });
        item.shares = [...item.shares.filter((s) => s.recipientId !== accountId), share];

        return item;
    }

    async setAccess(item: Item, accountId: string, access: Access): Promise<void> {
        const share = await this.api.send<{ recipientId: string; access: Access; createdAt: string }>('PATCH', `/v1/records/${item.id}/shares/${accountId}`, { body: { access } });
        item.shares = item.shares.map((s) => (s.recipientId === accountId ? share.body : s));
    }

    /** A new item key wrapped for every one of these recipients. All their keys are checked before any is used. */
    async shareKeys(recordId: string, shares: { recipientId: string; access: Access }[], itemKey: Uint8Array): Promise<{ recipientId: string; access: Access; key: string }[]> {
        const entries = shares.map((share) => ({ share, entry: this.entry(share.recipientId) }));
        for (const { entry } of entries) this.trusted(entry);

        return Promise.all(entries.map(async ({ share, entry }) => ({
            recipientId: share.recipientId, access: share.access, key: await this.wrap(recordId, entry, itemKey),
        })));
    }

    /**
     * Stops sharing with some people. The item key is replaced and everyone who stays gets the new one, so the people
     * removed cannot read later edits. They may have kept a copy of what they already saw.
     */
    async revoke(item: Item, accountIds: string[]): Promise<Item> {
        const staying = item.shares.filter((s) => !accountIds.includes(s.recipientId));

        return this.vault.rotate(item, (itemKey) => this.shareKeys(item.id, staying, itemKey));
    }
}

export { PinChangedError };
