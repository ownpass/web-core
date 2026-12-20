import { beforeEach, describe, expect, it } from 'vitest';
import { PinChangedError } from '../src/vault/pins.ts';
import { Sharing } from '../src/vault/sharing.ts';
import type { Item, Vault } from '../src/vault/vault.ts';
import { FakeVaultServer, makeUser, type TestUser } from '../src/testing/fakeVaultServer.ts';

let ann: TestUser;
let bob: TestUser;
let cy: TestUser;
let server: FakeVaultServer;
let vault: Vault;
let sharing: Sharing;
let item: Item;

const id = (user: TestUser) => user.unlocked.account.id;

beforeEach(async () => {
    [ann, bob, cy] = await Promise.all([makeUser('ann'), makeUser('bob'), makeUser('cy')]);
    server = new FakeVaultServer([ann, bob, cy]);
    vault = server.vault(ann);
    sharing = new Sharing(server.client(ann), vault, ann.unlocked.secretKey);
    await sharing.loadDirectory();
    item = await vault.create('login', 'Router', { password: 'hunter2' });
});

describe('Sharing.search', () => {
    it('finds other accounts by part of the name or address, sorted by name', async () => {
        const found = await sharing.search('@EXAMPLE');

        expect(found.map((p) => p.name)).toEqual(['bob', 'cy']);
        expect(found[0]?.state).toBe('new');
        expect(found[0]?.fingerprint).toMatch(/^([0-9a-f]{4}-){7}[0-9a-f]{4}$/);
    });
});

describe('Sharing.share', () => {
    it('lets the recipient read the item', async () => {
        await sharing.share(item, id(bob), 'view');

        const theirs = server.vault(bob);
        const report = await theirs.sync();

        expect(report).toEqual({ warnings: [], unreadable: [] });
        expect(theirs.items.get(item.id)).toMatchObject({ name: 'Router', access: 'view', fields: { password: 'hunter2' } });
    });

    it('refuses someone who does not own the item', async () => {
        const attempt = sharing.share({ ...item, ownerId: id(bob) }, id(cy), 'view');

        await expect(attempt).rejects.toThrow(/Only the owner/);
    });

    it('refuses an account whose key differs from the pin, and sends nothing', async () => {
        vault.pins.check(id(bob), 'an-older-key');

        const attempt = sharing.share(item, id(bob), 'view');

        await expect(attempt).rejects.toThrow(PinChangedError);
        expect(server.records.get(item.id)?.shares).toEqual([]);
    });
});

describe('Sharing.setAccess', () => {
    it('changes what a recipient may do', async () => {
        await sharing.share(item, id(bob), 'view');

        await sharing.setAccess(item, id(bob), 'edit');

        expect(item.shares).toMatchObject([{ recipientId: id(bob), access: 'edit' }]);
        expect(server.records.get(item.id)?.shares[0]?.access).toBe('edit');
    });
});

describe('Sharing.revoke', () => {
    it('gives those who stay a new item key and removes the others', async () => {
        await sharing.share(item, id(bob), 'view');
        await sharing.share(item, id(cy), 'edit');
        const oldKey = item.itemKey;

        const rotated = await sharing.revoke(item, [id(bob)]);
        const stays = server.vault(cy);
        const gone = server.vault(bob);
        await stays.sync();
        await gone.sync();

        expect(rotated.itemKey).not.toEqual(oldKey);
        expect(rotated.shares.map((s) => s.recipientId)).toEqual([id(cy)]);
        expect(stays.items.get(item.id)?.fields.password).toBe('hunter2');
        expect(gone.items.has(item.id)).toBe(false);
    });

    it('does not rotate when a remaining recipient has an unaccepted new key', async () => {
        await sharing.share(item, id(bob), 'view');
        await sharing.share(item, id(cy), 'view');
        vault.pins.accept(id(cy), 'an-older-key');

        const attempt = sharing.revoke(item, [id(bob)]);

        await expect(attempt).rejects.toThrow(PinChangedError);
        expect(server.records.get(item.id)?.shares).toHaveLength(2);
    });
});
