import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryPinStore, Pins } from '../src/vault/pins.ts';
import { Sharing } from '../src/vault/sharing.ts';
import type { Vault } from '../src/vault/vault.ts';
import { FakeVaultServer, makeUser, MemorySeenStore, type StoredRecord, type TestUser } from '../src/testing/fakeVaultServer.ts';

let ann: TestUser;
let bob: TestUser;
let server: FakeVaultServer;
let vault: Vault;

const stored = (itemId: string) => server.records.get(itemId) as StoredRecord;

beforeEach(async () => {
    [ann, bob] = await Promise.all([makeUser('ann'), makeUser('bob')]);
    server = new FakeVaultServer([ann, bob]);
    vault = server.vault(ann);
});

describe('Vault.sync', () => {
    it('ignores an older version than this device saw before', async () => {
        const item = await vault.create('note', 'Plan', { text: 'one' });
        const old = stored(item.id).data;
        await vault.update(item, 'Plan', { text: 'two' });
        Object.assign(stored(item.id), { data: old, revision: 1 });
        server.touch(stored(item.id));

        const report = await vault.sync();

        expect(report.warnings[0]).toMatch(/older version/);
        expect(vault.items.get(item.id)?.fields.text).toBe('two');
    });

    it('ignores a record that comes back after it was deleted', async () => {
        const item = await vault.create('note', 'Plan', {});
        await vault.remove(item);
        stored(item.id).deletedAt = null;
        server.touch(stored(item.id));

        const report = await vault.sync();

        expect(report.warnings[0]).toMatch(/deleted/);
        expect(vault.items.has(item.id)).toBe(false);
    });

    it('reads everything again when the cursor expired, and warns about a dropped record', async () => {
        const item = await vault.create('note', 'Plan', {});
        await vault.sync();
        server.records.delete(item.id);
        server.expireCursor = true;

        const report = await vault.sync();

        expect(report.warnings).toEqual(['The server dropped "Plan" without telling you it was deleted.']);
        expect(vault.items.size).toBe(0);
    });

    it('lists a record it cannot decrypt as unreadable', async () => {
        const item = await vault.create('note', 'Plan', {});
        stored(item.id).data = '1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAA';

        const report = await server.vault(ann).sync();

        expect(report.unreadable).toEqual([item.id]);
    });

    it('blocks the items of an owner whose key changed', async () => {
        const item = await vault.create('note', 'Plan', {});
        const sharing = new Sharing(server.client(ann), vault, ann.unlocked.secretKey);
        await sharing.loadDirectory();
        await sharing.share(item, bob.unlocked.account.id, 'view');
        const pins = new Pins(new MemoryPinStore());
        pins.check(ann.unlocked.account.id, 'an-older-key');
        const theirs = server.vault(bob, pins);

        await theirs.sync();

        expect(theirs.items.size).toBe(0);
        expect(theirs.blocked.get(ann.unlocked.account.id)).toEqual({ pinned: 'an-older-key', offered: ann.unlocked.account.publicKey });
    });
});

describe('Vault.resync', () => {
    it('shows the items again once the new key was accepted', async () => {
        const item = await vault.create('note', 'Plan', {});
        const sharing = new Sharing(server.client(ann), vault, ann.unlocked.secretKey);
        await sharing.loadDirectory();
        await sharing.share(item, bob.unlocked.account.id, 'view');
        const pins = new Pins(new MemoryPinStore());
        pins.check(ann.unlocked.account.id, 'an-older-key');
        const theirs = server.vault(bob, pins);
        await theirs.sync();

        pins.accept(ann.unlocked.account.id, ann.unlocked.account.publicKey);
        await theirs.resync();

        expect(theirs.items.get(item.id)?.name).toBe('Plan');
        expect(theirs.blocked.size).toBe(0);
    });
});

describe('Vault.update', () => {
    it('keeps both versions when someone else changed the record first', async () => {
        const item = await vault.create('note', 'Plan', { text: 'start' });
        const other = server.vault(ann);
        await other.sync();
        await other.update(other.items.get(item.id)!, 'Plan', { text: 'theirs' });

        const result = await vault.update(item, 'Plan', { text: 'mine' });

        expect(result.item.fields.text).toBe('theirs');
        expect(result.conflictCopy).toMatchObject({ name: 'Plan (conflict)', fields: { text: 'mine' } });
    });

    it('makes no copy when both made the same edit', async () => {
        const item = await vault.create('note', 'Plan', { text: 'start' });
        const other = server.vault(ann);
        await other.sync();
        await other.update(other.items.get(item.id)!, 'Plan', { text: 'same' });

        const result = await vault.update(item, 'Plan', { text: 'same' });

        expect(result.conflictCopy).toBeUndefined();
        expect(server.records.size).toBe(1);
    });

    it('removes a field that was emptied and keeps the ones not edited', async () => {
        const item = await vault.create('note', 'Plan', { text: 'one', extra: 'two' });

        const result = await vault.update(item, 'Plan', { text: '' });

        expect(result.item.fields).toEqual({ extra: 'two' });
    });
});

describe('Vault.leave', () => {
    it('removes a shared item from our list and keeps it for the owner', async () => {
        const item = await vault.create('note', 'Plan', {});
        const sharing = new Sharing(server.client(ann), vault, ann.unlocked.secretKey);
        await sharing.loadDirectory();
        await sharing.share(item, bob.unlocked.account.id, 'view');
        const theirs = server.vault(bob, new Pins(new MemoryPinStore()), new MemorySeenStore());
        await theirs.sync();

        await theirs.leave(theirs.items.get(item.id)!);

        expect(theirs.items.size).toBe(0);
        expect(stored(item.id).shares).toEqual([]);
        expect(stored(item.id).deletedAt).toBeNull();
    });
});

describe('Vault.sync of a shared record', () => {
    it.each(['the owner revoked it', 'we left'])('shows it again when it is shared once more after %s', async (ending) => {
        // Arrange
        const item = await vault.create('note', 'Plan', {});
        const sharing = new Sharing(server.client(ann), vault, ann.unlocked.secretKey);
        await sharing.loadDirectory();
        const shared = await sharing.share(item, bob.unlocked.account.id, 'view');
        const theirs = server.vault(bob);
        await theirs.sync();
        if (ending === 'we left') {
            await theirs.leave(theirs.items.get(item.id)!);
            await vault.sync();
        } else {
            await sharing.revoke(shared, [bob.unlocked.account.id]);
        }
        await theirs.sync();
        await sharing.share(vault.items.get(item.id)!, bob.unlocked.account.id, 'view');

        // Act
        const report = await theirs.sync();

        // Assert
        expect(report.warnings).toEqual([]);
        expect(theirs.items.get(item.id)?.name).toBe('Plan');
    });
});

describe('Vault.lock', () => {
    it('drops the items and wipes the keys', async () => {
        const unlocked = { ...ann.unlocked, vaultKey: ann.unlocked.vaultKey.slice(), secretKey: ann.unlocked.secretKey.slice() };
        const { Vault } = await import('../src/vault/vault.ts');
        const locking = new Vault(server.client(ann), unlocked, new MemorySeenStore());
        await locking.create('note', 'Plan', {});

        locking.lock();

        expect(locking.items.size).toBe(0);
        expect([...unlocked.vaultKey, ...unlocked.secretKey].every((b) => b === 0)).toBe(true);
    });
});
