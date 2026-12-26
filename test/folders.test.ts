import { beforeEach, describe, expect, it } from 'vitest';
import { Folders } from '../src/vault/folders.ts';
import { planImport, runImport } from '../src/vault/import/run.ts';
import { readLastpass } from '../src/vault/import/lastpass.ts';
import { readOwnpass } from '../src/vault/import/ownpass.ts';
import { buildExport } from '../src/vault/export.ts';
import { FakeVaultServer, makeUser, type TestUser } from '../src/testing/fakeVaultServer.ts';

let ann: TestUser;
let server: FakeVaultServer;
let folders: Folders;

const open = () => new Folders(server.client(ann), ann.unlocked.account.id, ann.unlocked.secretKey);

beforeEach(async () => {
    ann = await makeUser('ann');
    server = new FakeVaultServer([ann]);
    folders = open();
    await folders.load();
});

describe('Folders.create', () => {
    it('nests a folder in another and stores no name in the clear', async () => {
        const work = await folders.create('Work', null);

        const servers = await folders.create('Servers', work);

        expect(folders.path(servers).map((f) => f.name)).toEqual(['Work', 'Servers']);
        expect(server.folders.get(ann.unlocked.account.id)?.data).not.toContain('Work');
    });

    it('keeps the folder another device made in the meantime', async () => {
        const other = open();
        await other.load();
        await other.create('Home', null);

        await folders.create('Work', null);

        expect(folders.children(null).map((f) => f.name)).toEqual(['Home', 'Work']);
    });
});

describe('Folders.update', () => {
    it('refuses to move a folder into its own folder', async () => {
        const work = await folders.create('Work', null);
        const servers = await folders.create('Servers', work);

        const moving = folders.update(work, 'Work', servers);

        await expect(moving).rejects.toThrow(/into itself/);
    });
});

describe('Folders.remove', () => {
    it('moves what was inside up one level', async () => {
        const work = await folders.create('Work', null);
        const servers = await folders.create('Servers', work);
        const old = await folders.create('Old', servers);
        await folders.place('record-1', servers);

        await folders.remove(servers);

        expect(folders.folderOf('record-1')).toBe(work);
        expect(folders.get(old)?.parent).toBe(work);
    });
});

describe('Folders.place', () => {
    it('puts a record back in the root', async () => {
        const work = await folders.create('Work', null);
        await folders.place('record-1', work);

        await folders.place('record-1', null);

        expect(folders.folderOf('record-1')).toBeNull();
    });
});

describe('import and export with folders', () => {
    it('turns LastPass folders into folders and exports them again', async () => {
        const vault = server.vault(ann);
        const file = readLastpass([['url', 'username', 'password', 'totp', 'extra', 'name', 'grouping'], ['https://a.test', 'ann', 'pw', '', '', 'A', 'Work\\Servers']]);

        const result = await runImport(vault, planImport(file.items, []).add, { unlocked: () => true, folders });

        const exported = buildExport(vault, folders).file;
        expect(result).toMatchObject({ added: 1, unfiled: false });
        expect(readOwnpass(JSON.parse(JSON.stringify(exported))).items[0]?.folder).toEqual(['Work', 'Servers']);
    });

    it('writes the folder in the note when the server has no folders', async () => {
        const vault = server.vault(ann);

        await runImport(vault, [{ type: 'login', name: 'A', fields: {}, folder: ['Work'] }], { unlocked: () => true });

        expect([...vault.items.values()][0]?.fields.note).toBe('Folder: Work');
    });
});
