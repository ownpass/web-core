import { padPayload } from '../../crypto/payload.ts';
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
}

export interface RunOptions {
    /** Asked before every item: a locked vault has no key left to encrypt with. */
    unlocked: () => boolean;
    onProgress?: (done: number) => void;
}

/** Writes the items one by one: the server takes one record per request. */
export async function runImport(vault: Pick<Vault, 'create'>, items: ImportItem[], { unlocked, onProgress }: RunOptions): Promise<ImportResult> {
    const result: ImportResult = { added: 0, failed: [], remaining: 0 };
    let inARow = 0;
    for (const [i, item] of items.entries()) {
        if (!unlocked() || inARow >= GIVE_UP_AFTER) {
            result.remaining = items.length - i;
            break;
        }
        try {
            await vault.create(item.type, item.name, item.fields, item.extra);
            result.added++;
            inARow = 0;
        } catch (error) {
            result.failed.push({ name: item.name, error });
            inARow++;
        }
        onProgress?.(i + 1);
    }

    return result;
}
