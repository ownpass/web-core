import { beforeEach, describe, expect, it } from 'vitest';
import { Groups, type AcceptStore } from '../src/vault/groups.ts';
import { Sharing } from '../src/vault/sharing.ts';
import type { Vault } from '../src/vault/vault.ts';
import { FakeVaultServer, makeUser, type TestUser } from '../src/testing/fakeVaultServer.ts';

class MemoryAcceptStore implements AcceptStore {
    private accepted: string[] = [];
    load = () => this.accepted;
    save = (accepted: string[]) => { this.accepted = accepted; };
}

interface Client {
    vault: Vault;
    sharing: Sharing;
    groups: Groups;
}

let ann: TestUser;
let bob: TestUser;
let cy: TestUser;
let server: FakeVaultServer;

const id = (user: TestUser) => user.unlocked.account.id;

async function client(user: TestUser): Promise<Client> {
    const vault = server.vault(user);
    const sharing = new Sharing(server.client(user), vault, user.unlocked.secretKey);
    await sharing.loadDirectory();
    await vault.sync();

    return { vault, sharing, groups: new Groups(vault, sharing, user.unlocked.secretKey, new MemoryAcceptStore()) };
}

const itemShares = (itemId: string) => server.records.get(itemId)?.shares.map((s) => [s.recipientId, s.access]).sort();

beforeEach(async () => {
    [ann, bob, cy] = await Promise.all([makeUser('ann'), makeUser('bob'), makeUser('cy')]);
    server = new FakeVaultServer([ann, bob, cy]);
});

/** Ann with a "Family" group holding Bob, and one item in it. */
async function family(access: 'view' | 'edit' = 'view') {
    const a = await client(ann);
    await a.groups.create('Family', [{ id: id(bob), access }]);
    const groupId = a.groups.list()[0]!.id;
    const item = await a.vault.create('login', 'Router', { password: 'hunter2' });
    await a.groups.setItemGroups(item.id, [groupId]);

    return { a, groupId, itemId: item.id };
}

describe('Groups.create', () => {
    it('lets a member see the group, and keeps it out of the items', async () => {
        const a = await client(ann);

        await a.groups.create('Family', [{ id: id(bob), access: 'edit' }]);
        const b = await client(bob);

        expect(b.groups.list()).toMatchObject([{ name: 'Family', ownerId: id(ann), members: [{ id: id(bob), access: 'edit' }] }]);
        expect(b.vault.items.size).toBe(0);
        expect(a.vault.items.size).toBe(0);
    });
});

describe('Groups.setItemGroups', () => {
    it('shares the item with the members at their access level', async () => {
        const { itemId } = await family('edit');

        const b = await client(bob);

        expect(b.vault.items.get(itemId)).toMatchObject({ name: 'Router', access: 'edit' });
    });

    it('revokes and replaces the item key when the item leaves the group', async () => {
        const { a, itemId } = await family();
        const oldKey = a.vault.items.get(itemId)!.itemKey;

        await a.groups.setItemGroups(itemId, []);

        expect(itemShares(itemId)).toEqual([]);
        expect(a.vault.items.get(itemId)!.itemKey).not.toEqual(oldKey);
    });

    it('gives back the earlier direct access when the item leaves the group', async () => {
        // Arrange
        const a = await client(ann);
        await a.groups.create('Family', [{ id: id(bob), access: 'edit' }]);
        const item = await a.vault.create('login', 'Router', {});
        await a.sharing.share(item, id(bob), 'view');
        await a.groups.setItemGroups(item.id, [a.groups.list()[0]!.id]);

        // Act
        await a.groups.setItemGroups(item.id, []);

        // Assert
        expect(itemShares(item.id)).toEqual([[id(bob), 'view']]);
    });

    it('uses the highest access of all groups of the item', async () => {
        // Arrange
        const { a, groupId, itemId } = await family('view');
        await a.groups.create('Admins', [{ id: id(bob), access: 'edit' }]);
        const admins = a.groups.list().find((g) => g.name === 'Admins')!;

        // Act
        await a.groups.setItemGroups(itemId, [groupId, admins.id]);

        // Assert
        expect(itemShares(itemId)).toEqual([[id(bob), 'edit']]);
    });

    it('keeps the groups when a member edits the item', async () => {
        // Arrange
        const { groupId, itemId } = await family('edit');
        const b = await client(bob);
        await b.vault.update(b.vault.items.get(itemId)!, 'Router', { password: 'changed' });
        const a = await client(ann);

        // Act
        const meta = await a.groups.meta(a.vault.items.get(itemId)!);

        // Assert
        expect(meta.groups).toEqual([groupId]);
    });
});

describe('Groups.save', () => {
    it('shares the items of the group with a new member', async () => {
        const { a, groupId, itemId } = await family();

        await a.groups.save(groupId, 'Family', [{ id: id(bob), access: 'view' }, { id: id(cy), access: 'edit' }]);

        expect(itemShares(itemId)).toEqual([[id(bob), 'view'], [id(cy), 'edit']]);
    });

    it('takes access away from a removed member', async () => {
        const { a, groupId, itemId } = await family();

        await a.groups.save(groupId, 'Family', []);
        const b = await client(bob);

        expect(itemShares(itemId)).toEqual([]);
        expect(b.groups.list()).toEqual([]);
    });
});

describe('Groups.remove', () => {
    it('ends the shares that came from the group', async () => {
        const { a, groupId, itemId } = await family();

        await a.groups.remove(groupId);

        expect(itemShares(itemId)).toEqual([]);
    });
});

describe('Groups.reconcile', () => {
    /** Bob puts an item in Ann's group, and Ann then adds Cy. */
    async function memberItemThenNewPerson() {
        const { a, groupId } = await family();
        const b = await client(bob);
        const item = await b.vault.create('login', 'Bank', {});
        await b.groups.setItemGroups(item.id, [groupId]);
        await a.groups.save(groupId, 'Family', [{ id: id(bob), access: 'view' }, { id: id(cy), access: 'view' }]);
        await b.vault.sync();

        return { b, groupId, itemId: item.id };
    }

    it('shares a member item with the owner of the group', async () => {
        const { groupId } = await family();
        const b = await client(bob);
        const item = await b.vault.create('login', 'Bank', {});

        await b.groups.setItemGroups(item.id, [groupId]);

        expect(itemShares(item.id)).toEqual([[id(ann), 'edit']]);
    });

    it('asks before sharing a member item with someone the owner added', async () => {
        const { b, groupId, itemId } = await memberItemThenNewPerson();

        const report = await b.groups.reconcile();

        expect(report.pending).toEqual([{ groupId, groupName: 'Family', accountId: id(cy), items: [itemId] }]);
        expect(itemShares(itemId)).toEqual([[id(ann), 'edit']]);
    });

    it('shares with the new person once accepted', async () => {
        const { b, groupId, itemId } = await memberItemThenNewPerson();
        b.groups.accept(groupId, id(cy));

        await b.groups.reconcile();

        expect(itemShares(itemId)).toEqual([[id(ann), 'edit'], [id(cy), 'view']]);
    });

    it('changes nothing when run again', async () => {
        const { a } = await family();
        server.log = [];

        await a.groups.reconcile();

        expect(server.log.filter((line) => !line.startsWith('GET'))).toEqual([]);
    });
});
