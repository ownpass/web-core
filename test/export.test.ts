import { beforeEach, describe, expect, it } from 'vitest';
import { buildExport } from '../src/vault/export.ts';
import { Sharing } from '../src/vault/sharing.ts';
import { FakeVaultServer, makeUser, type TestUser } from '../src/testing/fakeVaultServer.ts';

let ann: TestUser;
let bob: TestUser;
let server: FakeVaultServer;

beforeEach(async () => {
    [ann, bob] = await Promise.all([makeUser('ann'), makeUser('bob')]);
    server = new FakeVaultServer([ann, bob]);
});

describe('buildExport', () => {
    it('writes the entries and nothing else about the account', async () => {
        // Arrange
        const vault = server.vault(ann);
        await vault.create('login', 'Router', { password: 'hunter2' });

        // Act
        const { file, complete } = buildExport(vault);

        // Assert
        expect(Object.keys(file)).toEqual(['format', 'version', 'exportedAt', 'items']);
        expect(Object.keys(file.items[0]!)).toEqual(['id', 'type', 'name', 'fields', 'createdAt', 'updatedAt']);
        expect(file.items[0]).toMatchObject({ type: 'login', name: 'Router', fields: { password: 'hunter2' } });
        expect(complete).toBe(true);
    });

    it('includes the entries shared with us', async () => {
        const vault = server.vault(ann);
        const item = await vault.create('login', 'Router', { password: 'hunter2' });
        const sharing = new Sharing(server.client(ann), vault, ann.unlocked.secretKey);
        await sharing.loadDirectory();
        await sharing.share(item, bob.unlocked.account.id, 'view');
        const theirs = server.vault(bob);
        await theirs.sync();

        const { file } = buildExport(theirs);

        expect(file.items).toMatchObject([{ fields: { password: 'hunter2' } }]);
    });

    it('holds no keys', async () => {
        const vault = server.vault(ann);
        const item = await vault.create('login', 'Router', { password: 'hunter2' });

        const text = JSON.stringify(buildExport(vault).file);

        expect(text).not.toContain('itemKey');
        expect(text).not.toContain(JSON.stringify(item.itemKey));
    });

    it('says when a record could not be read', () => {
        const vault = server.vault(ann);
        vault.unreadable.add('broken-record');

        const { complete } = buildExport(vault);

        expect(complete).toBe(false);
    });
});
