import { padPayload } from '../../crypto/payload.ts';
import type { Folders } from '../folders.ts';
import type { Vault } from '../vault.ts';
import type { ImportItem } from './types.ts';

/** The name field of the item form takes no more. */
const MAX_NAME = 200;
/** What still fits in the data of a record once encrypted and encoded (openapi.yaml of ownpass/spec: 131072 characters). */
const MAX_PAYLOAD_BYTES = 98048;
/** After this many failures in a row the server is taken to be gone. */
const GIVE_UP_AFTER = 3;

export interface ImportPlan {
    add: ImportItem[];
    /** Already in the vault with the same type, name and contents. */
    duplicates: number;
    tooLarge: string[];
}

const fingerprint = ({ type, name, fields }: ImportItem): string => JSON.stringify([type, name, Object.entries(fields).filter(([, v]) => v !== '').sort(([a], [b]) => (a < b ? -1 : 1))]);

/** Decides what an import will write. Running the same file again adds only what is still missing. */
export function planImport(items: ImportItem[], existing: Iterable<ImportItem>): ImportPlan {
    const have = new Set([...existing].map(fingerprint));
    const plan: ImportPlan = { add: [], duplicates: 0, tooLarge: [] };
    for (const original of items) {
        const item = { ...original, name: original.name.slice(0, MAX_NAME) || 'Untitled' };
        if (have.has(fingerprint(item))) plan.duplicates++;
        else if (padPayload({ ...item.extra, v: 1, type: item.type, name: item.name, fields: item.fields }).length > MAX_PAYLOAD_BYTES) plan.tooLarge.push(item.name);
        else plan.add.push(item);
    }

    return plan;
}

export interface ImportResult {
    added: number;
    failed: { name: string; error: unknown }[];
    /** Items not tried, because the vault locked or the server stopped answering. */
    remaining: number;
    /** Set when items were added but could not be put in their folders. */
    unfiled: boolean;
}

export interface RunOptions {
    /** Asked before every item: a locked vault has no key left to encrypt with. */
    unlocked: () => boolean;
    onProgress?: (done: number) => void;
    /** Where items with a folder go. Without it the folder is written in their note. */
    folders?: Pick<Folders, 'file'>;
}

/** Items are filed this many at a time, so that a run that breaks off leaves few unfiled. */
const FILE_EVERY = 50;

/** For a server without folders: the folder stays readable in the note. */
function noteFolder(item: ImportItem): ImportItem {
    if (!item.folder?.length) return item;
    const field = item.type === 'note' ? 'text' : 'note';

    return { ...item, fields: { ...item.fields, [field]: [item.fields[field], `Folder: ${item.folder.join('/')}`].filter(Boolean).join('\n') } };
}

/** Writes the items one by one: the server takes one record per request. */
export async function runImport(vault: Pick<Vault, 'create'>, items: ImportItem[], { unlocked, onProgress, folders }: RunOptions): Promise<ImportResult> {
    const result: ImportResult = { added: 0, failed: [], remaining: 0, unfiled: false };
    let inARow = 0;
    let filing: { recordId: string; path: string[] }[] = [];
    const file = async () => {
        const batch = filing;
        filing = [];
        if (!batch.length) return;
        try {
            if (!unlocked()) throw new Error('Locked');
            await folders?.file(batch);
        } catch {
            result.unfiled = true;
        }
    };
    for (const [i, item] of items.entries()) {
        if (!unlocked() || inARow >= GIVE_UP_AFTER) {
            result.remaining = items.length - i;
            break;
        }
        try {
            const written = folders ? item : noteFolder(item);
            const made = await vault.create(written.type, written.name, written.fields, written.extra);
            if (folders && item.folder?.length) filing.push({ recordId: made.id, path: item.folder });
            result.added++;
            inARow = 0;
        } catch (error) {
            result.failed.push({ name: item.name, error });
            inARow++;
        }
        onProgress?.(i + 1);
        if (filing.length >= FILE_EVERY) await file();
    }
    await file();

    return result;
}
