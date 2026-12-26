import { describe, expect, it } from 'vitest';
import { buildExport } from '../src/vault/export.ts';
import { parseCsv } from '../src/vault/import/csv.ts';
import { readImportFile } from '../src/vault/import/read.ts';
import { planImport, runImport } from '../src/vault/import/run.ts';
import { zipEntries } from '../src/vault/import/zip.ts';
import { FakeVaultServer, makeUser } from '../src/testing/fakeVaultServer.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

const LASTPASS = 'url,username,password,totp,extra,name,grouping,fav';

/** A ZIP with one file, stored or deflated. Checksums are left at zero: the reader does not use them. */
async function zip(name: string, content: string, method: 0 | 8): Promise<Uint8Array> {
    const raw = bytes(content);
    const data = method === 0 ? raw : new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    const path = bytes(name);
    const header = (size: number, fill: (view: DataView) => void) => {
        const out = new Uint8Array(size);
        fill(new DataView(out.buffer));

        return out;
    };
    const local = header(30, (v) => { v.setUint32(0, 0x04034b50, true); v.setUint16(8, method, true); v.setUint32(18, data.length, true); v.setUint16(26, path.length, true); });
    const central = header(46, (v) => { v.setUint32(0, 0x02014b50, true); v.setUint16(10, method, true); v.setUint32(20, data.length, true); v.setUint16(28, path.length, true); });
    const end = header(22, (v) => { v.setUint32(0, 0x06054b50, true); v.setUint16(10, 1, true); v.setUint32(16, 30 + path.length + data.length, true); });

    return new Uint8Array(await new Blob([local, path, data, central, path, end] as Uint8Array<ArrayBuffer>[]).arrayBuffer());
}

const proton = (...items: unknown[]) => JSON.stringify({ version: '1', encrypted: false, vaults: { a: { name: 'Personal', items } } });

const protonLogin = (content: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ state: 1, data: { type: 'login', metadata: { name: 'Mail', note: '' }, content, extraFields: [] }, ...more });

describe('parseCsv', () => {
    it('keeps commas, quotes and line breaks inside quoted values', () => {
        const rows = parseCsv('a,b\r\n"1,2","say ""hi""\nbye"\r\n');

        expect(rows).toEqual([['a', 'b'], ['1,2', 'say "hi"\nbye']]);
    });

    it('refuses a file that was cut off inside a value', () => {
        expect(() => parseCsv('a\n"never closed')).toThrow('cut off');
    });
});

describe('zipEntries', () => {
    it.each([0, 8] as const)('reads a file stored with method %i', async (method) => {
        const archive = await zip('Proton Pass/data.json', 'hello hello hello', method);

        const content = await zipEntries(archive).get('Proton Pass/data.json')!();

        expect(new TextDecoder().decode(content)).toBe('hello hello hello');
    });
});

describe('readImportFile: OwnPass', () => {
    it('reads back what the export wrote', async () => {
        // Arrange
        const ann = await makeUser('ann');
        const vault = new FakeVaultServer([ann]).vault(ann);
        await vault.create('login', 'Router', { password: 'hunter2' }, { custom: 1 });
        const exported = JSON.stringify(buildExport(vault).file);

        // Act
        const file = await readImportFile(bytes(exported));

        // Assert
        expect(file.items).toEqual([{ type: 'login', name: 'Router', fields: { password: 'hunter2' }, extra: { custom: 1 } }]);
        expect(file.warnings).toEqual([]);
    });

    it('leaves out what is not an item, such as a group', async () => {
        const source = JSON.stringify({ format: 'ownpass-export', version: 1, items: [{ type: '@group', name: 'x', fields: {} }] });

        const file = await readImportFile(bytes(source));

        expect(file.items).toEqual([]);
        expect(file.warnings).toHaveLength(1);
    });

    it('refuses a newer version', async () => {
        const source = JSON.stringify({ format: 'ownpass-export', version: 2, items: [] });

        await expect(readImportFile(bytes(source))).rejects.toThrow('newer version');
    });
});

describe('readImportFile: LastPass', () => {
    it('reads a login', async () => {
        const source = `${LASTPASS}\nhttps://example.com,ann,hunter2,JBSWY3DPEHPK3PXP,a note,Mail,Work,0`;

        const file = await readImportFile(bytes(source));

        expect(file.items).toEqual([{ type: 'login', name: 'Mail', fields: { username: 'ann', password: 'hunter2', url: 'https://example.com', note: 'a note' }, folder: ['Work'] },
            { type: 'mfa', name: 'Mail', fields: { otp: 'JBSWY3DPEHPK3PXP', account: 'ann' }, folder: ['Work'] }]);
    });

    it('turns a credit card note into a card', async () => {
        const source = `${LASTPASS}\nhttp://sn,,,,"NoteType:Credit Card\nName on Card:Ann\nNumber:4111\nSecurity Code:123\nStart Date:,\nExpiration Date:June,2030\nNotes:one\ntwo",Visa,,0`;

        const file = await readImportFile(bytes(source));

        expect(file.items).toEqual([{ type: 'card', name: 'Visa', fields: { holder: 'Ann', number: '4111', cvc: '123', expiry: '06/2030', note: 'one\ntwo' } }]);
    });

    it('writes passport dates the way date fields want them', async () => {
        const source = `${LASTPASS}\nhttp://sn,,,,"NoteType:Passport\nNumber:X1\nExpiration Date:March,5,2031",Passport,,0`;

        const file = await readImportFile(bytes(source));

        expect(file.items[0]!.fields).toEqual({ kind: 'Passport', number: 'X1', expires: '2031-03-05' });
    });

    it('keeps a note of an unknown kind whole', async () => {
        const source = `${LASTPASS}\nhttp://sn,,,,"NoteType:Server\nHostname:box",Box,(none),0`;

        const file = await readImportFile(bytes(source));

        expect(file.items).toEqual([{ type: 'note', name: 'Box', fields: { text: 'NoteType:Server\nHostname:box' } }]);
    });
});

describe('readImportFile: Proton Pass', () => {
    it('reads a login from the ZIP', async () => {
        const archive = await zip('Proton Pass/data.json', proton(protonLogin({ itemUsername: 'ann', itemEmail: 'ann@example.com', password: 'hunter2', urls: ['https://a.test', 'https://b.test'] })), 0);

        const file = await readImportFile(archive);

        expect(file.items).toEqual([{ type: 'login', name: 'Mail', fields: { username: 'ann', password: 'hunter2', url: 'https://a.test', otherUrls: 'https://b.test', note: 'E-mail: ann@example.com' } }]);
    });

    it('makes a separate authenticator for a one-time code', async () => {
        const source = proton(protonLogin({ itemUsername: 'ann', totpUri: 'JBSWY3DPEHPK3PXP' }));

        const file = await readImportFile(bytes(source));

        expect(file.items).toEqual([{ type: 'login', name: 'Mail', fields: { username: 'ann' } },
            { type: 'mfa', name: 'Mail', fields: { otp: 'JBSWY3DPEHPK3PXP', account: 'ann' } }]);
    });

    it('leaves out what is in the trash', async () => {
        const file = await readImportFile(bytes(proton(protonLogin({}, { state: 2 }))));

        expect(file.items).toEqual([]);
        expect(file.warnings[0]).toContain('trash');
    });

    it('reads a credit card', async () => {
        const card = { state: 1, data: { type: 'creditCard', metadata: { name: 'Visa', note: '' }, content: { number: '4111', expirationDate: '2030-06', verificationNumber: '123' } } };

        const file = await readImportFile(bytes(proton(card)));

        expect(file.items[0]).toEqual({ type: 'card', name: 'Visa', fields: { number: '4111', cvc: '123', expiry: '06/2030' } });
    });

    it('keeps extra fields in the note', async () => {
        const raw = protonLogin({ password: 'p' });
        const item = { ...raw, data: { ...raw.data, extraFields: [{ fieldName: 'PIN', type: 'hidden', data: { content: '0000' } }] } };

        const file = await readImportFile(bytes(proton(item)));

        expect(file.items[0]!.fields.note).toBe('PIN: 0000');
    });

    it('reads the CSV export', async () => {
        const source = 'type,name,url,autofillUrls,email,username,password,note,totp,createTime,modifyTime,vault\nlogin,Mail,https://a.test,,ann@example.com,,hunter2,,,1,1,Personal';

        const file = await readImportFile(bytes(source));

        expect(file.items).toEqual([{ type: 'login', name: 'Mail', fields: { username: 'ann@example.com', password: 'hunter2', url: 'https://a.test' } }]);
    });

    it('asks for an export without encryption', async () => {
        const archive = await zip('Proton Pass/data.pgp', 'x', 0);

        await expect(readImportFile(archive)).rejects.toThrow('encrypted');
    });
});

describe('readImportFile', () => {
    it('refuses a file of another kind', async () => {
        await expect(readImportFile(bytes('hello,world'))).rejects.toThrow('not an export');
    });
});

describe('planImport', () => {
    it('skips what the vault already has', () => {
        const existing = [{ type: 'login', name: 'Mail', fields: { username: 'ann', password: 'p' } }];

        const plan = planImport([{ type: 'login', name: 'Mail', fields: { password: 'p', username: 'ann' } }, { type: 'login', name: 'Mail', fields: { password: 'other' } }], existing);

        expect(plan.duplicates).toBe(1);
        expect(plan.add).toHaveLength(1);
    });

    it('leaves out an item too large for a record', () => {
        const plan = planImport([{ type: 'note', name: 'Big', fields: { text: 'x'.repeat(100_000) } }], []);

        expect(plan.tooLarge).toEqual(['Big']);
        expect(plan.add).toEqual([]);
    });
});

describe('runImport', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map((name) => ({ type: 'login', name, fields: {} }));

    it('saves each item in the vault', async () => {
        const ann = await makeUser('ann');
        const vault = new FakeVaultServer([ann]).vault(ann);

        const result = await runImport(vault, items, { unlocked: () => true });

        expect(result).toEqual({ added: 5, failed: [], remaining: 0, unfiled: false });
        expect(vault.items.size).toBe(5);
    });

    it('stops when the vault locks', async () => {
        let checks = 0;

        const result = await runImport({ create: async () => ({}) as never }, items, { unlocked: () => ++checks <= 2 });

        expect(result).toMatchObject({ added: 2, remaining: 3 });
    });

    it('gives up after three failures in a row', async () => {
        const create = async () => { throw new Error('offline'); };

        const result = await runImport({ create }, items, { unlocked: () => true });

        expect(result.failed).toHaveLength(3);
        expect(result.remaining).toBe(2);
    });
});

describe('readImportFile: Proton Pass vaults', () => {
    it('makes a folder of each vault when there are several', async () => {
        const item = { state: 1, data: { type: 'note', metadata: { name: 'N', note: 'x' }, content: {} } };
        const source = JSON.stringify({ vaults: { a: { name: 'Home', items: [item] }, b: { name: 'Work', items: [item] } } });

        const file = await readImportFile(bytes(source));

        expect(file.items.map((i) => i.folder)).toEqual([['Home'], ['Work']]);
    });
});
