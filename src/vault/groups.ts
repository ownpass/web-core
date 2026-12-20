import { utf8, fromUtf8 } from '../crypto/encoding.ts';
import { decrypt, encrypt, hkdf } from '../crypto/primitives.ts';
import type { Sharing } from './sharing.ts';
import { GROUP_TYPE, type Item, type Vault } from './vault.ts';

type Access = 'view' | 'edit';

export interface Member {
    id: string;
    access: Access;
}

/** A sharing group (crypto-spec 7.9). Only its owner changes it. `members` does not list the owner. */
export interface Group {
    id: string;
    ownerId: string;
    name: string;
    members: Member[];
}

/** What the owner of an item remembers about its groups. */
export interface GroupMeta {
    groups: string[];
    /** Recipients whose share is managed by a group, with the access they had on their own before (or null). */
    auto: Record<string, { direct: Access | null }>;
}

/** Someone another person put in a group, whom we have not yet agreed to give our items to. */
export interface Pending {
    groupId: string;
    groupName: string;
    accountId: string;
    items: string[];
}

export interface ReconcileReport {
    pending: Pending[];
    errors: string[];
}

/** The people this device agreed to share with through a group of someone else. */
export interface AcceptStore {
    load(): string[];
    save(accepted: string[]): void;
}

export class LocalAcceptStore implements AcceptStore {
    constructor(private readonly accountId: string, private readonly storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage) {}

    load(): string[] {
        try {
            return JSON.parse(this.storage.getItem(`ownpass.accepted.${this.accountId}`) ?? '[]') as string[];
        } catch {
            return [];
        }
    }

    save(accepted: string[]): void {
        this.storage.setItem(`ownpass.accepted.${this.accountId}`, JSON.stringify(accepted));
    }
}

const highest = (a: Access | null, b: Access): Access => (a === 'edit' || b === 'edit' ? 'edit' : 'view');

function membersOf(record: Item): Member[] {
    try {
        const value: unknown = JSON.parse(record.fields.members ?? '[]');
        if (!Array.isArray(value)) return [];

        return (value as Member[]).filter((m) => typeof m?.id === 'string' && (m.access === 'view' || m.access === 'edit'));
    } catch {
        return [];
    }
}

/**
 * Groups are a client side rule on top of per item sharing: the server only ever sees ordinary shares. Each account
 * manages the shares of its own items.
 */
export class Groups {
    private queue: Promise<unknown> = Promise.resolve();

    constructor(private readonly vault: Vault, private readonly sharing: Sharing, private readonly secretKey: Uint8Array, private readonly accepted: AcceptStore) {}

    list(): Group[] {
        return [...this.vault.groups.values()]
            .map((record) => ({ id: record.id, ownerId: record.ownerId, name: record.name, members: membersOf(record) }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    /** Everyone in a group except ourselves. Its owner can always edit. */
    others(group: Group): Member[] {
        const all: Member[] = [{ id: group.ownerId, access: 'edit' }, ...group.members.filter((m) => m.id !== group.ownerId)];

        return all.filter((m) => m.id !== this.vault.accountId);
    }

    async create(name: string, members: Member[]): Promise<ReconcileReport> {
        await this.sharing.loadDirectory();
        const record = await this.vault.create(GROUP_TYPE, name, { members: JSON.stringify(members) });
        await this.shareGroup(record.id);

        return this.reconcile();
    }

    async save(groupId: string, name: string, members: Member[]): Promise<ReconcileReport> {
        await this.sharing.loadDirectory();
        await this.vault.rewrite(this.own(groupId), { name, fields: { members: JSON.stringify(members) } });
        await this.shareGroup(groupId);

        return this.reconcile();
    }

    async remove(groupId: string): Promise<ReconcileReport> {
        await this.vault.remove(this.own(groupId));

        return this.reconcile();
    }

    private own(groupId: string): Item {
        const record = this.vault.groups.get(groupId);
        if (!record || record.ownerId !== this.vault.accountId) throw new Error('Only the owner can change a group.');

        return record;
    }

    /** Makes the shares of a group record match its members, so each of them can read the group. */
    private async shareGroup(groupId: string): Promise<void> {
        let record = this.own(groupId);
        const members = new Set(membersOf(record).map((m) => m.id));
        const gone = record.shares.filter((s) => !members.has(s.recipientId)).map((s) => s.recipientId);
        if (gone.length) record = await this.sharing.revoke(record, gone);
        for (const id of members) {
            if (record.shares.some((s) => s.recipientId === id) || this.sharing.nameOf(id) === null) continue;
            record = await this.sharing.share(record, id, 'view');
        }
    }

    private async metaKey(): Promise<Uint8Array> {
        // From the account key and not the vault key, so that rotating the vault key leaves it readable.
        return hkdf(this.secretKey, 'ownpass/v1/owner-meta');
    }

    private aad(item: Item): string {
        return `ownpass/v1/group-meta:${item.ownerId}:${item.id}`;
    }

    /** The groups of one of our own items. Encrypted so that only we can write it, whoever else can edit the item. */
    async meta(item: Item): Promise<GroupMeta> {
        const sealed = item.extra.sharing;
        if (typeof sealed !== 'string') return { groups: [], auto: {} };

        return JSON.parse(fromUtf8(await decrypt(await this.metaKey(), sealed, this.aad(item)))) as GroupMeta;
    }

    private async writeMeta(item: Item, meta: GroupMeta): Promise<Item> {
        const sealed = await encrypt(await this.metaKey(), utf8(JSON.stringify(meta)), this.aad(item));

        return this.vault.rewrite(item, { extra: { ...item.extra, sharing: sealed } });
    }

    /** Puts one of our items in exactly these groups, and shares or revokes to match. */
    async setItemGroups(itemId: string, groupIds: string[]): Promise<ReconcileReport> {
        const item = this.vault.items.get(itemId);
        if (!item || item.ownerId !== this.vault.accountId) throw new Error('Only the owner can change the groups of an item.');
        const meta = await this.meta(item);
        // Choosing a group is agreeing to everyone who is in it now.
        for (const group of this.list().filter((g) => groupIds.includes(g.id))) {
            for (const member of this.others(group)) this.accept(group.id, member.id);
        }
        await this.writeMeta(item, { ...meta, groups: groupIds });

        return this.reconcile();
    }

    accept(groupId: string, accountId: string): void {
        const key = `${groupId}:${accountId}`;
        const all = this.accepted.load();
        if (!all.includes(key)) this.accepted.save([...all, key]);
    }

    /** Brings the shares of our items in line with their groups. Runs one at a time. */
    reconcile(): Promise<ReconcileReport> {
        const next = this.queue.then(() => this.run());
        this.queue = next.catch(() => undefined);

        return next;
    }

    private async run(): Promise<ReconcileReport> {
        const report: ReconcileReport = { pending: [], errors: [] };
        const mine = [...this.vault.items.values()].filter((i) => i.ownerId === this.vault.accountId && i.extra.sharing !== undefined);
        const owned = this.list().filter((g) => g.ownerId === this.vault.accountId);
        if (mine.length === 0 && owned.length === 0) return report;
        await this.sharing.loadDirectory();

        for (const group of owned) {
            try {
                await this.shareGroup(group.id);
            } catch (e) {
                report.errors.push(`The group "${group.name}" could not be shared: ${(e as Error).message}`);
            }
        }
        for (const item of mine) {
            try {
                await this.apply(item, report);
            } catch (e) {
                report.errors.push(`The sharing of "${item.name}" could not be updated: ${(e as Error).message}`);
            }
        }

        return report;
    }

    private async apply(start: Item, report: ReconcileReport): Promise<void> {
        let item = start;
        const meta = await this.meta(item);
        const groups = this.list().filter((g) => meta.groups.includes(g.id));
        // A group we cannot read for now is not a group that ended: taking access away then would be wrong.
        const unsure = meta.groups.some((id) => !this.vault.groups.has(id) && (this.vault.blocked.size > 0 || this.vault.unreadable.has(id)));
        const accepted = this.accepted.load();

        const wanted = new Map<string, Access>();
        for (const group of groups) {
            for (const member of this.others(group)) {
                // Not on the server any more: there is no key to share with.
                if (this.sharing.nameOf(member.id) === null) continue;
                const agreed = group.ownerId === this.vault.accountId || accepted.includes(`${group.id}:${member.id}`)
                    || item.shares.some((s) => s.recipientId === member.id);
                if (agreed) wanted.set(member.id, highest(wanted.get(member.id) ?? null, member.access));
                else this.ask(report, group, member.id, item.id);
            }
        }

        // Remember who we are about to share with before doing it, so an interrupted run can still take it back.
        const auto = { ...meta.auto };
        for (const id of wanted.keys()) auto[id] ??= { direct: item.shares.find((s) => s.recipientId === id)?.access ?? null };
        if (Object.keys(auto).length !== Object.keys(meta.auto).length) item = await this.writeMeta(item, { ...meta, auto });

        for (const [id, access] of wanted) {
            const target = highest(auto[id]?.direct ?? null, access);
            const share = item.shares.find((s) => s.recipientId === id);
            if (!share) item = await this.sharing.share(item, id, target);
            else if (share.access !== target) await this.sharing.setAccess(item, id, target);
        }

        const ended = Object.keys(auto).filter((id) => !wanted.has(id));
        if (unsure || ended.length === 0) return;
        const revoke: string[] = [];
        for (const id of ended) {
            const direct = auto[id]?.direct ?? null;
            if (!item.shares.some((s) => s.recipientId === id)) continue;
            if (direct === null) revoke.push(id);
            else await this.sharing.setAccess(item, id, direct);
        }
        if (revoke.length) item = await this.sharing.revoke(item, revoke);
        for (const id of ended) delete auto[id];
        await this.writeMeta(item, { ...meta, auto });
    }

    private ask(report: ReconcileReport, group: Group, accountId: string, itemId: string): void {
        let pending = report.pending.find((p) => p.groupId === group.id && p.accountId === accountId);
        if (!pending) {
            pending = { groupId: group.id, groupName: group.name, accountId, items: [] };
            report.pending.push(pending);
        }
        pending.items.push(itemId);
    }
}
