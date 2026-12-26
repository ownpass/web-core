/** One item read from a file, not yet in the vault. */
export interface ImportItem {
    type: string;
    name: string;
    fields: Record<string, string>;
    /** The names of the folders to put it in, from the top down. */
    folder?: string[];
    /** Payload keys an OwnPass file carried that this client does not know. */
    extra?: Record<string, unknown>;
}

export interface ImportFile {
    source: 'OwnPass' | 'LastPass' | 'Proton Pass';
    items: ImportItem[];
    /** What the file holds that will not come across, in sentences for the person. */
    warnings: string[];
}

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const text = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '');

export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** An item with its empty fields left out. Lines that have no field of their own go under the note. */
export function item(type: string, name: string, fields: Record<string, string>, notes: string[] = []): ImportItem {
    // A secure note keeps its writing in `text`, every other type in `note`.
    const target = type === 'note' ? 'text' : 'note';
    const all = { ...fields, [target]: [fields[target] ?? '', ...notes].filter((line) => line !== '').join('\n') };

    return { type, name, fields: Object.fromEntries(Object.entries(all).filter(([, value]) => value !== '')) };
}

/** A one-time code is an item of its own, next to the login it came with. Nothing when there is no code. */
export function authenticator(name: string, otp: string, account: string): ImportItem[] {
    return otp ? [item('mfa', name, { otp, account })] : [];
}
