import type { ApiClient } from '../api/client.ts';
import { ApiError } from '../api/client.ts';
import type { Unlocked } from '../auth/login.ts';
import { fromB64u } from '../crypto/encoding.ts';
import { aad, unwrapShare, uuidv7 } from '../crypto/keys.ts';
import { padPayload, parsePayload, type Payload } from '../crypto/payload.ts';
import { decrypt, encrypt, randomBytes } from '../crypto/primitives.ts';
import { mergeTypes, type ItemType } from './itemTypes.ts';
import { MemoryPinStore, PinChangedError, Pins } from './pins.ts';

export type Access = 'owner' | 'edit' | 'view';

/** A record as the server sends it (openapi.yaml of ownpass/spec, Record). */
export interface ApiRecord {
    id: string;
    ownerId: string;
    revision: number;
    access: Access;
    keyType: 'vault' | 'share';
    key: string | null;
    data: string | null;
    ownerPublicKey?: string;
    shares?: { recipientId: string; access: 'view' | 'edit'; createdAt: string }[];
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
}

/** A decrypted record. It only ever exists in memory while the vault is unlocked. */
export interface Item {
    id: string;
    ownerId: string;
    revision: number;
    access: Access;
    type: string;
    name: string;
    fields: Record<string, string>;
    /** Top-level payload keys this client does not know, kept when the record is rewritten (crypto-spec 7.2). */
    extra: Record<string, unknown>;
    shares: { recipientId: string; access: 'view' | 'edit'; createdAt: string }[];
    createdAt: string;
    updatedAt: string;
    itemKey: Uint8Array;
}

/** What this device has seen of each record, to notice a server that goes back in time (crypto-spec 7.5). */
export interface SeenStore {
    load(): Record<string, { revision: number; deleted: boolean }>;
    save(seen: Record<string, { revision: number; deleted: boolean }>): void;
}

export class LocalSeenStore implements SeenStore {
    constructor(private readonly accountId: string, private readonly storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage) {}

    load(): Record<string, { revision: number; deleted: boolean }> {
        try {
            return JSON.parse(this.storage.getItem(`ownpass.seen.${this.accountId}`) ?? '{}') as Record<string, { revision: number; deleted: boolean }>;
        } catch {
            return {};
        }
    }

    save(seen: Record<string, { revision: number; deleted: boolean }>): void {
        this.storage.setItem(`ownpass.seen.${this.accountId}`, JSON.stringify(seen));
    }
}

export interface SyncReport {
    /** Things that look like a misbehaving server. The person is told, and nothing is overwritten. */
    warnings: string[];
    /** Records that could not be decrypted. */
    unreadable: string[];
}

export interface SaveResult {
    item: Item;
    /** Set when someone else changed the record first: the edit was kept as this copy. */
    conflictCopy?: Item;
}

const same = (a: Record<string, string>, b: Record<string, string>): boolean => {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);

    return [...keys].every((key) => (a[key] ?? '') === (b[key] ?? ''));
};

/** The payload type of a sharing group (crypto-spec 7.9). No item type can have an id with an @. */
export const GROUP_TYPE = '@group';

/** The decrypted records of the signed in account, and everything that changes them. */
export class Vault {
    items = new Map<string, Item>();
    /** Sharing groups are records too, but they are not items and no screen lists them as one. */
    groups = new Map<string, Item>();
    /** Records that arrived but could not be decrypted. */
    unreadable = new Set<string>();
    types: ItemType[] = mergeTypes([]);
    /** Owners whose key changed since it was pinned. Their items are not shown until the person decides. */
    blocked = new Map<string, { pinned: string; offered: string }>();
    private cursor: string | null = null;
    private seen: Record<string, { revision: number; deleted: boolean }>;

    constructor(private readonly api: ApiClient, private readonly me: Unlocked, private readonly seenStore: SeenStore, readonly pins: Pins = new Pins(new MemoryPinStore())) {
        this.seen = seenStore.load();
    }

    get accountId(): string {
        return this.me.account.id;
    }

    get publicKey(): string {
        return this.me.account.publicKey;
    }

    get isAdmin(): boolean {
        return this.me.account.role === 'admin';
    }

    get displayName(): string {
        return this.me.account.name;
    }

    async loadTypes(): Promise<void> {
        this.types = mergeTypes(await this.api.get<unknown[]>('/v1/item-types'));
    }

    /** Brings the local records up to date with the change feed, or does a full sync when there is no cursor yet. */
    async sync(): Promise<SyncReport> {
        const report: SyncReport = { warnings: [], unreadable: [] };
        try {
            await this.pull(report);
        } catch (e) {
            if (!(e instanceof ApiError) || e.status !== 410) throw e;
            // The server forgot the position we kept: read everything again instead of trusting our copy.
            this.cursor = null;
            await this.pull(report);
        }
        this.seenStore.save(this.seen);

        return report;
    }

    private async pull(report: SyncReport): Promise<void> {
        const full = this.cursor === null;
        const present = new Set<string>();
        let cursor = this.cursor;
        let more = true;
        while (more) {
            const page = await this.api.get<{ records: ApiRecord[]; cursor: string; hasMore: boolean }>('/v1/records', {
                query: { limit: '200', ...(cursor ? { since: cursor } : {}) },
            });
            for (const record of page.records) {
                present.add(record.id);
                await this.apply(record, report);
            }
            cursor = page.cursor;
            more = page.hasMore;
        }
        if (full) {
            for (const [id, item] of [...this.items, ...this.groups]) {
                if (present.has(id)) continue;
                // A shared record may leave the list when the share ends. One of ours may not just disappear.
                if (item.access === 'owner' && this.seen[id] && !this.seen[id].deleted) report.warnings.push(`The server dropped "${item.name}" without telling you it was deleted.`);
                this.drop(id);
            }
        }
        this.cursor = cursor;
    }

    private async apply(record: ApiRecord, report: SyncReport): Promise<void> {
        const before = this.seen[record.id];
        if (record.deletedAt !== null) {
            this.drop(record.id);
            this.seen[record.id] = { revision: Math.max(record.revision, before?.revision ?? 0), deleted: true };

            return;
        }
        // Only a delete of our own record is for good: a share that ended can be given again (crypto-spec 7.8.5).
        if (before?.deleted && record.ownerId === this.accountId) {
            report.warnings.push('The server sent back a record that was deleted. It was ignored.');

            return;
        }
        if (before && record.revision < before.revision) {
            report.warnings.push('The server sent an older version of a record than this device saw before. It was ignored.');

            return;
        }
        try {
            this.put(await this.open(record));
            this.unreadable.delete(record.id);
            this.seen[record.id] = { revision: record.revision, deleted: false };
        } catch (e) {
            if (e instanceof PinChangedError) {
                this.blocked.set(e.accountId, { pinned: e.pinned, offered: e.offered });
                for (const [id, item] of [...this.items, ...this.groups]) if (item.ownerId === e.accountId) this.drop(id);
            } else {
                this.unreadable.add(record.id);
                report.unreadable.push(record.id);
            }
        }
    }

    /** After the person accepted a changed key: read everything again, now with the new pin. */
    async resync(): Promise<SyncReport> {
        this.cursor = null;
        this.blocked.clear();

        return this.sync();
    }

    /** Decrypts one record: the item key from the vault key (own) or from the share key (shared with us). */
    async open(record: ApiRecord): Promise<Item> {
        if (record.key === null || record.data === null) throw new Error('A record without content');
        if (record.keyType === 'share') this.pins.check(record.ownerId, record.ownerPublicKey ?? '');
        const itemKey = record.keyType === 'vault'
            ? await decrypt(this.me.vaultKey, record.key, aad.itemKey(record.ownerId, record.id))
            : await unwrapShare(record.key, record.ownerId, fromB64u(record.ownerPublicKey ?? ''), this.accountId, this.me.secretKey, record.id);
        const payload = parsePayload(await decrypt(itemKey, record.data, aad.itemData(record.ownerId, record.id)));
        const { v: _v, type, name, fields, ...extra } = payload;

        return {
            id: record.id, ownerId: record.ownerId, revision: record.revision, access: record.access, type, name,
            fields: Object.fromEntries(Object.entries(fields).filter(([, value]) => typeof value === 'string')) as Record<string, string>,
            extra, shares: record.shares ?? [], createdAt: record.createdAt, updatedAt: record.updatedAt, itemKey,
        };
    }

    async create(type: string, name: string, fields: Record<string, string>, extra: Record<string, unknown> = {}): Promise<Item> {
        const id = uuidv7();
        const itemKey = randomBytes(32);
        const body = {
            id,
            key: await encrypt(this.me.vaultKey, itemKey, aad.itemKey(this.accountId, id)),
            data: await this.seal(itemKey, this.accountId, id, { ...extra, v: 1, type, name, fields }),
        };
        const record = await this.api.post<ApiRecord>('/v1/records', body);

        return this.store(await this.open(record));
    }

    /** Writes a change that is not worth a conflict copy. A record changed elsewhere fails with 412. */
    async rewrite(item: Item, changes: Partial<Pick<Item, 'name' | 'fields' | 'extra'>>): Promise<Item> {
        const next = { ...item, ...changes };
        const payload: Payload = { ...next.extra, v: 1, type: next.type, name: next.name, fields: next.fields };
        const data = await this.seal(item.itemKey, item.ownerId, item.id, payload);
        const record = (await this.api.send<ApiRecord>('PUT', `/v1/records/${item.id}`, { body: { data }, headers: { 'If-Match': `"${item.revision}"` } })).body;

        return this.store(await this.open(record));
    }

    /**
     * Saves an edit. When the record changed since we loaded it, nothing is overwritten: if the contents differ, our
     * version is kept as a new record named "(conflict)" and the server's version stays (crypto-spec 7.6).
     */
    async update(item: Item, name: string, fields: Record<string, string>): Promise<SaveResult> {
        const merged = this.mergeFields(item.fields, fields);
        const payload: Payload = { ...item.extra, v: 1, type: item.type, name, fields: merged };
        const data = await this.seal(item.itemKey, item.ownerId, item.id, payload);
        try {
            const record = (await this.api.send<ApiRecord>('PUT', `/v1/records/${item.id}`, { body: { data }, headers: { 'If-Match': `"${item.revision}"` } })).body;
            return { item: this.store(await this.open(record)) };
        } catch (e) {
            if (!(e instanceof ApiError) || e.status !== 412) throw e;
        }

        const latest = await this.open(await this.api.get<ApiRecord>(`/v1/records/${item.id}`));
        this.store(latest);
        if (latest.name === name && same(latest.fields, merged)) return { item: latest };

        return { item: latest, conflictCopy: await this.create(item.type, `${name} (conflict)`, merged) };
    }

    /** Deletes one of our own records: the server keeps a tombstone so other devices learn of it. */
    async remove(item: Item): Promise<void> {
        await this.api.send('DELETE', `/v1/records/${item.id}`, { headers: { 'If-Match': `"${item.revision}"` } });
        this.drop(item.id);
        this.seen[item.id] = { revision: item.revision + 1, deleted: true };
        this.seenStore.save(this.seen);
    }

    /**
     * Replaces the item key (crypto-spec 7.8.5). `wrap` makes a share key for every recipient that stays. The server
     * deletes every other share in the same step, so a removed person cannot read later edits.
     */
    async rotate(item: Item, wrap: (itemKey: Uint8Array) => Promise<{ recipientId: string; access: 'view' | 'edit'; key: string }[]>): Promise<Item> {
        const itemKey = randomBytes(32);
        const payload: Payload = { ...item.extra, v: 1, type: item.type, name: item.name, fields: item.fields };
        const body = {
            key: await encrypt(this.me.vaultKey, itemKey, aad.itemKey(this.accountId, item.id)),
            data: await this.seal(itemKey, this.accountId, item.id, payload),
            shares: await wrap(itemKey),
        };
        const record = (await this.api.send<ApiRecord>('POST', `/v1/records/${item.id}/rotate`, { body, headers: { 'If-Match': `"${item.revision}"` } })).body;

        return this.store(await this.open(record));
    }

    /** Removes a record somebody shared with us from our own list. The owner keeps it. */
    async leave(item: Item): Promise<void> {
        await this.api.send('DELETE', `/v1/records/${item.id}/shares/${this.accountId}`);
        this.drop(item.id);
        this.seen[item.id] = { revision: item.revision, deleted: true };
        this.seenStore.save(this.seen);
    }

    /** Fields the type does not list are kept, an empty value removes the field. */
    private mergeFields(current: Record<string, string>, edited: Record<string, string>): Record<string, string> {
        const out: Record<string, string> = { ...current, ...edited };
        for (const [name, value] of Object.entries(out)) {
            if (value === '') delete out[name];
        }

        return out;
    }

    private put(item: Item): void {
        (item.type === GROUP_TYPE ? this.groups : this.items).set(item.id, item);
    }

    private drop(id: string): void {
        this.items.delete(id);
        this.groups.delete(id);
    }

    private store(item: Item): Item {
        this.put(item);
        this.seen[item.id] = { revision: item.revision, deleted: false };
        this.seenStore.save(this.seen);

        return item;
    }

    private seal(itemKey: Uint8Array, ownerId: string, id: string, payload: Payload): Promise<string> {
        return encrypt(itemKey, padPayload(payload), aad.itemData(ownerId, id));
    }

    /** Everything is dropped when the vault locks. */
    lock(): void {
        this.items.clear();
        this.groups.clear();
        this.unreadable.clear();
        this.cursor = null;
        this.me.vaultKey.fill(0);
        this.me.secretKey.fill(0);
    }
}
