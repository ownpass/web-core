import { ApiError, type ApiClient } from '../api/client.ts';
import { fromUtf8 } from '../crypto/encoding.ts';
import { aad } from '../crypto/keys.ts';
import { padBytes } from '../crypto/payload.ts';
import { decrypt, encrypt, hkdf } from '../crypto/primitives.ts';

export interface Folder {
    id: string;
    name: string;
    /** Null at the top. */
    parent: string | null;
}

/** The decrypted folder document (crypto-spec 7.11). Unknown keys are kept when it is written again. */
interface FolderDocument {
    v: 1;
    folders: Folder[];
    /** Record id to folder id. */
    items: Record<string, string>;
}

const ATTEMPTS = 3;
export const MAX_FOLDER_NAME = 100;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const empty = (): FolderDocument => ({ v: 1, folders: [], items: {} });

function parse(bytes: Uint8Array): FolderDocument {
    const value: unknown = JSON.parse(fromUtf8(bytes));
    if (!isObject(value)) throw new Error('The folders are damaged.');
    if (value.v !== 1) throw new Error('The folders were written by a newer version of OwnPass.');
    if (!Array.isArray(value.folders) || !isObject(value.items)) throw new Error('The folders are damaged.');
    if (!value.folders.every((f) => isObject(f) && typeof f.id === 'string' && typeof f.name === 'string')) throw new Error('The folders are damaged.');

    return value as unknown as FolderDocument;
}

/** The parent a folder is shown under. One that is missing, or leads in a circle, puts the folder at the top. */
function parentIn(doc: FolderDocument, id: string): string | null {
    const byId = new Map(doc.folders.map((f) => [f.id, f]));
    const parent = byId.get(id)?.parent ?? null;
    const seen = new Set([id]);
    for (let next = parent; next !== null; next = byId.get(next)?.parent ?? null) {
        if (seen.has(next) || !byId.has(next)) return null;
        seen.add(next);
    }

    return parent;
}

function cleanName(name: string): string {
    const clean = name.trim().slice(0, MAX_FOLDER_NAME);
    if (!clean) throw new Error('A folder needs a name.');

    return clean;
}

/** The folders of the signed in account and which record is in which. They are private to it, also for shared records. */
export class Folders {
    /** False until loaded, and on a server that has no folders. */
    available = false;
    private doc = empty();
    private revision = 0;
    /** Changes run one after another, so two of them never start from the same revision. */
    private queue: Promise<unknown> = Promise.resolve();

    constructor(private readonly api: ApiClient, private readonly accountId: string, private readonly secretKey: Uint8Array) {}

    async load(): Promise<void> {
        let stored: { data: string | null; revision: number };
        try {
            stored = await this.api.get('/v1/account/folders');
        } catch (e) {
            if (e instanceof ApiError && e.status === 404) {
                this.available = false;

                return;
            }
            throw e;
        }
        // An older one than seen before is a server going back in time.
        if (stored.revision >= this.revision) {
            const doc = stored.data === null ? empty() : parse(await decrypt(await this.key(), stored.data, aad.folders(this.accountId)));
            this.doc = doc;
            this.revision = stored.revision;
        }
        this.available = true;
    }

    /** The folders inside one folder, or at the top, by name. */
    children(parent: string | null): Folder[] {
        return this.doc.folders.filter((f) => parentIn(this.doc, f.id) === parent).sort((a, b) => a.name.localeCompare(b.name));
    }

    /** Every folder, each followed by what is inside it. */
    tree(): (Folder & { depth: number })[] {
        const walk = (parent: string | null, depth: number): (Folder & { depth: number })[] =>
            this.children(parent).flatMap((f) => [{ ...f, parent, depth }, ...walk(f.id, depth + 1)]);

        return walk(null, 0);
    }

    get(id: string): Folder | undefined {
        const folder = this.doc.folders.find((f) => f.id === id);

        return folder && { ...folder, parent: parentIn(this.doc, id) };
    }

    /** The folders from the top down to this one. */
    path(id: string | null): Folder[] {
        const folder = id === null ? undefined : this.get(id);

        return folder ? [...this.path(folder.parent), folder] : [];
    }

    /** The folder a record is in, null for the root. */
    folderOf(recordId: string): string | null {
        const id = Object.hasOwn(this.doc.items, recordId) ? this.doc.items[recordId] as string : null;

        return this.doc.folders.some((f) => f.id === id) ? id : null;
    }

    async create(name: string, parent: string | null): Promise<string> {
        const id = crypto.randomUUID();
        const clean = cleanName(name);
        await this.change((doc) => { doc.folders.push({ id, name: clean, parent }); });

        return id;
    }

    /** Renames a folder, moves it, or both. */
    async update(id: string, name: string, parent: string | null): Promise<void> {
        const clean = cleanName(name);
        await this.change((doc) => {
            const folder = doc.folders.find((f) => f.id === id);
            if (!folder) throw new Error('That folder is gone.');
            for (let next = parent; next !== null; next = parentIn(doc, next)) {
                if (next === id) throw new Error('A folder cannot be moved into itself.');
            }
            Object.assign(folder, { name: clean, parent });
        });
    }

    /** Deletes a folder. What was in it moves up one level. */
    async remove(id: string): Promise<void> {
        await this.change((doc) => {
            if (!doc.folders.some((f) => f.id === id)) return;
            const up = parentIn(doc, id);
            for (const folder of doc.folders) if (folder.parent === id) folder.parent = up;
            for (const [record, folder] of Object.entries(doc.items)) {
                if (folder !== id) continue;
                if (up === null) delete doc.items[record];
                else doc.items[record] = up;
            }
            doc.folders = doc.folders.filter((f) => f.id !== id);
        });
    }

    /** Puts a record in a folder, or in the root with null. */
    async place(recordId: string, folder: string | null): Promise<void> {
        await this.change((doc) => {
            if (folder === null) delete doc.items[recordId];
            else if (doc.folders.some((f) => f.id === folder)) doc.items[recordId] = folder;
            else throw new Error('That folder is gone.');
        });
    }

    /** Files records under folder names, creating the folders that are not there yet. One write for all of them. */
    async file(entries: { recordId: string; path: string[] }[]): Promise<void> {
        if (!entries.length) return;
        await this.change((doc) => {
            for (const { recordId, path } of entries) {
                let parent: string | null = null;
                for (const part of path.map((p) => p.trim().slice(0, MAX_FOLDER_NAME)).filter(Boolean)) {
                    let folder: Folder | undefined = doc.folders.find((f) => f.name === part && parentIn(doc, f.id) === parent);
                    if (!folder) {
                        folder = { id: crypto.randomUUID(), name: part, parent };
                        doc.folders.push(folder);
                    }
                    parent = folder.id;
                }
                if (parent !== null) doc.items[recordId] = parent;
            }
        });
    }

    /**
     * Applies a change and stores the result. When another device wrote first, its document is read and the change is
     * made again on top of it.
     */
    private change(apply: (doc: FolderDocument) => void): Promise<void> {
        const run = async () => {
            if (!this.available) await this.load();
            if (!this.available) throw new Error('This server has no folders yet.');
            for (let attempt = 1; ; attempt++) {
                const next = structuredClone(this.doc);
                apply(next);
                const data = await encrypt(await this.key(), padBytes(JSON.stringify(next)), aad.folders(this.accountId));
                try {
                    const { body } = await this.api.send<{ revision: number }>('PUT', '/v1/account/folders', { body: { data, expectedRevision: this.revision } });
                    this.doc = next;
                    this.revision = body.revision;

                    return;
                } catch (e) {
                    if (!(e instanceof ApiError) || (e.status !== 412 && e.status !== 413)) throw e;
                    if (e.status === 413) throw new Error('There are too many folders and filed items to store.');
                    if (attempt >= ATTEMPTS) throw new Error('The folders keep changing elsewhere. Try again.');
                    await this.load();
                }
            }
        };
        const done = this.queue.then(run, run);
        this.queue = done.catch(() => undefined);

        return done;
    }

    private key(): Promise<Uint8Array> {
        // From the account key and not the vault key, so that rotating the vault key leaves it readable.
        return hkdf(this.secretKey, 'ownpass/v1/folders');
    }
}
