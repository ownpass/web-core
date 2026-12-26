import { count, isObject, list, type ImportFile, type ImportItem } from './types.ts';

/** Item type ids as the server takes them. This also keeps out "@group", which is not an item. */
const TYPE_ID = /^[a-z][a-z0-9-]{0,31}$/;
/** Payload keys that are not "unknown keys": `sharing` belongs to the groups of the account that wrote the file. */
const OWN_KEYS = ['v', 'type', 'name', 'fields', 'sharing'];

/** The file of vault/export.ts. It is read as untrusted input: anyone can have written it. */
export function readOwnpass(data: Record<string, unknown>): ImportFile {
    if (data.version !== 1) throw new Error('This file was written by a newer version of OwnPass.');

    const items: ImportItem[] = [];
    let damaged = 0;
    for (const raw of list(data.items)) {
        if (!isObject(raw) || typeof raw.type !== 'string' || !TYPE_ID.test(raw.type) || typeof raw.name !== 'string' || !isObject(raw.fields)) {
            damaged++;
            continue;
        }
        const fields = Object.fromEntries(Object.entries(raw.fields).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''));
        const extra = Object.fromEntries(Object.entries(isObject(raw.extra) ? raw.extra : {}).filter(([key]) => !OWN_KEYS.includes(key)));
        const folder = list(raw.folder).filter((part): part is string => typeof part === 'string' && part !== '');
        items.push({ type: raw.type, name: raw.name, fields, ...(folder.length ? { folder } : {}), ...(Object.keys(extra).length ? { extra } : {}) });
    }

    return { source: 'OwnPass', items, warnings: damaged ? [`${count(damaged, 'item')} in the file could not be understood and will be left out.`] : [] };
}
