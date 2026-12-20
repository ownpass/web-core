import { parseCsv } from './csv.ts';
import { readLastpass } from './lastpass.ts';
import { readOwnpass } from './ownpass.ts';
import { readProtonCsv, readProtonJson } from './proton.ts';
import { isObject, type ImportFile } from './types.ts';
import { zipEntries } from './zip.ts';

/** Larger files than any export of passwords, but small enough to hold in memory. */
export const MAX_FILE_BYTES = 200 * 1024 * 1024;

const UNKNOWN = 'This file is not an export from OwnPass, LastPass or Proton Pass.';

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

function readJson(source: string): ImportFile {
    let data: unknown;
    try {
        data = JSON.parse(source);
    } catch {
        throw new Error('This file is damaged: it could not be read to the end.');
    }
    if (isObject(data) && data.format === 'ownpass-export') return readOwnpass(data);
    if (isObject(data) && isObject(data.vaults)) return readProtonJson(data);

    throw new Error(UNKNOWN);
}

async function readZip(bytes: Uint8Array): Promise<ImportFile> {
    const entries = zipEntries(bytes);
    const find = (file: string) => [...entries].find(([name]) => name === file || name.endsWith(`/${file}`))?.[1];
    const json = find('data.json');
    if (json) return readJson(decode(await json()));
    if (find('data.pgp')) throw new Error('This export is encrypted. Export from Proton Pass again without a password.');

    throw new Error(UNKNOWN);
}

/** Tells the formats apart by what is in the file, not by its name. */
export async function readImportFile(bytes: Uint8Array): Promise<ImportFile> {
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) return readZip(bytes);
    const source = decode(bytes).replace(/^\uFEFF/, '');
    if (source.trimStart().startsWith('{')) return readJson(source);

    const header = (source.split(/\r?\n/, 1)[0] ?? '').split(',').map((column) => column.replace(/"/g, '').trim());
    const has = (...columns: string[]) => columns.every((column) => header.includes(column));
    if (has('url', 'username', 'password', 'extra', 'name', 'grouping')) return readLastpass(parseCsv(source));
    if (has('type', 'name', 'url', 'username', 'password', 'note', 'vault')) return readProtonCsv(parseCsv(source));

    throw new Error(UNKNOWN);
}
