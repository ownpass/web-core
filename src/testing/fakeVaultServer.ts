import { ApiClient } from '../api/client.ts';
import type { Unlocked } from '../auth/login.ts';
import { toB64u } from '../crypto/encoding.ts';
import { initCrypto, randomBytes, x25519PublicKey } from '../crypto/primitives.ts';
import { Pins, MemoryPinStore } from '../vault/pins.ts';
import { Vault, type SeenStore } from '../vault/vault.ts';

export interface StoredShare {
    recipientId: string;
    access: 'view' | 'edit';
    key: string;
    createdAt: string;
}

export interface StoredRecord {
    id: string;
    ownerId: string;
    key: string;
    data: string;
    revision: number;
    seq: number;
    deletedAt: string | null;
    shares: StoredShare[];
    /** Recipients whose share ended. Their change feed shows a tombstone, like the real server's. */
    ended?: string[];
}

export interface StoredGrant {
    id: string;
    ownerId: string;
    contactId: string;
    waitDays: number;
    key: string;
    status: 'ready' | 'requested' | 'released';
}

export interface TestUser {
    name: string;
    unlocked: Unlocked;
}

const NOW = '2026-01-01T00:00:00Z';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string) => json(status, { title: code, status, code });

export class MemorySeenStore implements SeenStore {
    private seen: Record<string, { revision: number; deleted: boolean }> = {};
    load = () => structuredClone(this.seen);
    save = (seen: Record<string, { revision: number; deleted: boolean }>) => { this.seen = structuredClone(seen); };
}

/** An account with real keys. No password is involved, so there is no slow key derivation. */
export async function makeUser(name: string): Promise<TestUser> {
    await initCrypto();
    const secretKey = randomBytes(32);
    const account = {
        id: `id-${name}`, name, email: `${name}@example.com`, role: 'user' as const, status: 'active' as const,
        mfaEnabled: false, publicKey: toB64u(await x25519PublicKey(secretKey)), createdAt: NOW,
    };

    return { name, unlocked: { account, vaultKey: randomBytes(32), secretKey } };
}

/** The record, share and directory endpoints of openapi.yaml of ownpass/spec, as far as the client uses them. */
export class FakeVaultServer {
    records = new Map<string, StoredRecord>();
    /** The folder document of each account. */
    folders = new Map<string, { data: string; revision: number }>();
    grants: StoredGrant[] = [];
    /** A public key this server hands out instead of the real one of an account. */
    forgedKeys = new Map<string, string>();
    log: string[] = [];
    /** Answer 410 to the next request that carries a cursor. */
    expireCursor = false;
    /** The account keys of users who set them up with `addAccountKeys`. */
    accounts = new Map<string, { keys: Record<string, any>; authKey: string; recoveryAuthKey: string; recoveryProtectedVaultKey: string }>();
    /** Called before a key rotation is looked at, to change something behind the client's back. */
    beforeRotate: () => void = () => {};
    /** How the answer to a key rotation gets lost: before or after it was applied. */
    loseRotation: 'before' | 'after' | null = null;
    private seq = 0;

    constructor(readonly users: TestUser[]) {}

    client(user: TestUser): ApiClient {
        const api = new ApiClient(async (url, init) => this.handle(user.unlocked.account.id, String(url), init));
        api.setSession({ accessToken: 'token', accessTokenExpiresAt: NOW, refreshToken: 'refresh', refreshTokenExpiresAt: NOW });

        return api;
    }

    vault(user: TestUser, pins: Pins = new Pins(new MemoryPinStore()), seen: SeenStore = new MemorySeenStore()): Vault {
        // A copy of the keys: locking a vault wipes them.
        const unlocked = { ...user.unlocked, vaultKey: user.unlocked.vaultKey.slice(), secretKey: user.unlocked.secretKey.slice() };

        return new Vault(this.client(user), unlocked, seen, pins);
    }

    touch(record: StoredRecord): void {
        record.seq = ++this.seq;
    }

    private setShares(record: StoredRecord, shares: StoredShare[]): void {
        const now = shares.map((s) => s.recipientId);
        const gone = [...(record.ended ?? []), ...record.shares.map((s) => s.recipientId)];
        record.ended = [...new Set(gone)].filter((id) => !now.includes(id));
        record.shares = shares;
    }

    private user(id: string): TestUser | undefined {
        return this.users.find((u) => u.unlocked.account.id === id);
    }

    private rotateKeys(me: string, body: any): Response {
        if (this.loseRotation === 'before') throw new TypeError('Failed to fetch');
        this.beforeRotate();
        const account = this.accounts.get(me);
        if (!account || body.currentAuthKey !== account.authKey) return problem(401, 'invalid_credentials');
        const live = [...this.records.values()].filter((r) => r.ownerId === me && r.deletedAt === null);
        const sent = new Map<string, any>(body.records.map((r: any) => [r.id, r]));
        if (live.length !== sent.size || live.some((r) => sent.get(r.id)?.expectedRevision !== r.revision)) return problem(409, 'revision_conflict');

        const grants = this.grants.filter((g) => g.ownerId === me);
        const wrapped = new Map<string, string>((body.emergencyGrants ?? []).map((g: any) => [g.id, g.key]));
        if (grants.length !== wrapped.size || grants.some((g) => !wrapped.has(g.id))) return problem(409, 'grants_mismatch');
        for (const grant of grants) grant.key = wrapped.get(grant.id)!;

        for (const record of live) {
            const next = sent.get(record.id);
            record.key = next.key;
            record.data = next.data ?? record.data;
            if (next.shares) this.setShares(record, next.shares.map((s: StoredShare) => ({ ...s, createdAt: NOW })));
            record.revision++;
            this.touch(record);
        }
        account.keys = { ...account.keys, protectedVaultKey: body.protectedVaultKey, encryptedPrivateKey: body.encryptedPrivateKey };
        account.recoveryProtectedVaultKey = body.recoveryProtectedVaultKey;
        if (this.loseRotation === 'after') throw new TypeError('Failed to fetch');

        return new Response(null, { status: 204 });
    }

    private person(id: string) {
        const { name, email, publicKey } = this.user(id)!.unlocked.account;

        return { id, name, email, publicKey: this.forgedKeys.get(id) ?? publicKey };
    }

    private grantView(grant: StoredGrant, viewerId: string) {
        return {
            id: grant.id, owner: this.person(grant.ownerId), contact: this.person(grant.contactId), waitDays: grant.waitDays,
            status: grant.status, requestedAt: null, availableAt: null, createdAt: NOW, ...(grant.ownerId === viewerId ? { key: grant.key } : {}),
        };
    }

    private emergency(me: string, method: string, path: string, body: any): Response {
        if (path === '/v1/emergency-access' && method === 'GET') {
            const of = (pick: (g: StoredGrant) => string) => this.grants.filter((g) => pick(g) === me).map((g) => this.grantView(g, me));

            return json(200, { granted: of((g) => g.ownerId), received: of((g) => g.contactId) });
        }
        if (path === '/v1/emergency-access') {
            const grant: StoredGrant = { id: body.id, ownerId: me, contactId: body.contactId, waitDays: body.waitDays, key: body.key, status: 'ready' };
            this.grants.push(grant);

            return json(201, this.grantView(grant, me));
        }
        const grant = this.grants.find((g) => path === `/v1/emergency-access/${g.id}/vault` && g.contactId === me);
        if (!grant) return problem(404, 'not_found');
        if (grant.status !== 'released') return problem(403, 'not_released');
        const records = [...this.records.values()].filter((r) => r.ownerId === grant.ownerId && r.deletedAt === null);

        return json(200, {
            ownerId: grant.ownerId, ownerPublicKey: this.person(grant.ownerId).publicKey, key: grant.key, next: null,
            records: records.map((r) => ({ id: r.id, revision: r.revision, key: r.key, data: r.data, updatedAt: NOW })),
        });
    }

    private view(record: StoredRecord, viewerId: string) {
        const owner = record.ownerId === viewerId;
        const share = record.shares.find((s) => s.recipientId === viewerId);
        const live = record.deletedAt === null && (owner || share !== undefined);

        return {
            id: record.id, ownerId: record.ownerId, revision: record.revision,
            access: owner ? 'owner' : share?.access ?? 'view', keyType: owner ? 'vault' : 'share',
            key: live ? (owner ? record.key : share?.key ?? null) : null,
            data: live ? record.data : null,
            ...(owner ? { shares: record.shares.map(({ key: _key, ...rest }) => rest) } : { ownerPublicKey: this.user(record.ownerId)?.unlocked.account.publicKey }),
            createdAt: NOW, updatedAt: NOW, deletedAt: live ? null : record.deletedAt ?? NOW,
        };
    }

    private handle(me: string, url: string, init?: RequestInit): Response {
        const target = new URL(url, 'http://x');
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const match = new Headers(init?.headers).get('If-Match');
        this.log.push(`${method} ${target.pathname}`);

        const account = this.accounts.get(me);
        if (target.pathname === '/v1/account/folders') {
            const stored = this.folders.get(me);
            if (method === 'GET') return json(200, stored ?? { data: null, revision: 0 });
            if (body.expectedRevision !== (stored?.revision ?? 0)) return problem(412, 'revision_conflict');
            this.folders.set(me, { data: body.data, revision: body.expectedRevision + 1 });

            return json(200, { revision: body.expectedRevision + 1 });
        }
        if (target.pathname === '/v1/account/keys') return account ? json(200, account.keys) : problem(404, 'not_found');
        if (target.pathname === '/v1/auth/recovery') {
            return account && body.recoveryAuthKey === account.recoveryAuthKey
                ? json(200, { accountId: me, recoveryProtectedVaultKey: account.recoveryProtectedVaultKey })
                : problem(401, 'invalid_credentials');
        }
        if (target.pathname.startsWith('/v1/emergency-access')) return this.emergency(me, method, target.pathname, body);
        if (target.pathname === '/v1/account/rotate-keys') return this.rotateKeys(me, body);
        if (target.pathname === '/v1/directory') {
            return json(200, { items: this.users.map((u) => u.unlocked.account).map(({ id, name, email, publicKey }) => ({ id, name, email, publicKey })), nextCursor: null });
        }
        if (target.pathname === '/v1/records' && method === 'GET') {
            const since = target.searchParams.get('since');
            if (since !== null && this.expireCursor) {
                this.expireCursor = false;

                return problem(410, 'cursor_expired');
            }
            const records = [...this.records.values()]
                .filter((r) => r.seq > Number(since ?? 0) && (r.ownerId === me || r.shares.some((s) => s.recipientId === me) || r.ended?.includes(me)))
                .filter((r) => since !== null || (r.deletedAt === null && !r.ended?.includes(me)));

            return json(200, { records: records.map((r) => this.view(r, me)), cursor: String(this.seq), hasMore: false });
        }
        if (target.pathname === '/v1/records' && method === 'POST') {
            const record = { id: body.id, ownerId: me, key: body.key, data: body.data, revision: 1, seq: 0, deletedAt: null, shares: [] };
            this.records.set(body.id, record);
            this.touch(record);

            return json(201, this.view(record, me));
        }

        const [, id, action, recipientId] = target.pathname.match(/^\/v1\/records\/([^/]+)(?:\/(shares|rotate))?(?:\/([^/]+))?$/) ?? [];
        const record = this.records.get(id ?? '');
        if (!record || record.deletedAt !== null) return problem(404, 'not_found');
        if (match !== null && match !== `"${record.revision}"`) return problem(412, 'revision_mismatch');

        if (action === 'shares' && method === 'POST') {
            const share = { recipientId: body.recipientId, access: body.access, key: body.key, createdAt: NOW };
            this.setShares(record, [...record.shares.filter((s) => s.recipientId !== body.recipientId), share]);
            this.touch(record);

            return json(201, { recipientId: share.recipientId, access: share.access, createdAt: NOW });
        }
        if (action === 'shares' && method === 'PATCH') {
            const share = record.shares.find((s) => s.recipientId === recipientId);
            if (!share) return problem(404, 'not_found');
            share.access = body.access;
            this.touch(record);

            return json(200, { recipientId: share.recipientId, access: share.access, createdAt: NOW });
        }
        if (action === 'shares' && method === 'DELETE') {
            this.setShares(record, record.shares.filter((s) => s.recipientId !== recipientId));
            this.touch(record);

            return new Response(null, { status: 204 });
        }
        if (action === 'rotate') {
            record.key = body.key;
            record.data = body.data;
            this.setShares(record, body.shares.map((s: StoredShare) => ({ ...s, createdAt: NOW })));
            record.revision++;
            this.touch(record);

            return json(200, this.view(record, me));
        }
        if (method === 'PUT') {
            record.data = body.data;
            record.revision++;
            this.touch(record);
        }
        if (method === 'DELETE') {
            record.deletedAt = NOW;
            record.revision++;
            this.touch(record);

            return new Response(null, { status: 204 });
        }

        return json(200, this.view(record, me));
    }
}
