import builtin from './builtinTypes.json' with { type: 'json' };

export type FieldKind = 'text' | 'textarea' | 'url' | 'email' | 'date';

export interface ItemField {
    name: string;
    label: string;
    type?: FieldKind;
    secret?: boolean;
    password?: boolean;
    otp?: boolean;
    barcode?: boolean;
    barcodeFormat?: boolean;
    primary?: boolean;
    copy?: boolean;
    open?: boolean;
    optional?: boolean;
    expires?: boolean;
    choices?: string[];
}

export interface ItemType {
    id: string;
    label: string;
    plural?: string;
    subtitle?: string;
    fields: ItemField[];
}

const KINDS: readonly string[] = ['text', 'textarea', 'url', 'email', 'date'];
const FLAGS = ['secret', 'password', 'otp', 'barcode', 'barcodeFormat', 'primary', 'copy', 'open', 'optional', 'expires'] as const;
const TYPE_KEYS = ['id', 'label', 'plural', 'subtitle', 'fields'];
const FIELD_KEYS = ['name', 'label', 'type', 'choices', ...FLAGS];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const shortText = (value: unknown, min: number, max: number): value is string => typeof value === 'string' && value.length >= min && value.length <= max;

function validateField(raw: unknown): ItemField | null {
    if (!isObject(raw) || Object.keys(raw).some((key) => !FIELD_KEYS.includes(key))) return null;
    if (typeof raw.name !== 'string' || !/^[a-z][A-Za-z0-9_]{0,31}$/.test(raw.name) || !shortText(raw.label, 1, 60)) return null;
    if (raw.type !== undefined && (typeof raw.type !== 'string' || !KINDS.includes(raw.type))) return null;
    for (const flag of FLAGS) {
        if (raw[flag] !== undefined && typeof raw[flag] !== 'boolean') return null;
    }
    if (raw.choices !== undefined && (!Array.isArray(raw.choices) || raw.choices.length > 50 || !raw.choices.every((c) => shortText(c, 0, 60)))) return null;

    return raw as unknown as ItemField;
}

/**
 * A definition from the server is untrusted input (crypto-spec 7.7). It either validates in full or it is dropped:
 * unknown properties, wrong kinds, duplicate field names and a subtitle that names no field all make it invalid.
 */
export function validateItemType(raw: unknown): ItemType | null {
    if (!isObject(raw) || Object.keys(raw).some((key) => !TYPE_KEYS.includes(key))) return null;
    if (typeof raw.id !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(raw.id) || !shortText(raw.label, 1, 60)) return null;
    if (raw.plural !== undefined && !shortText(raw.plural, 0, 60)) return null;
    if (!Array.isArray(raw.fields) || raw.fields.length < 1 || raw.fields.length > 40) return null;

    const fields: ItemField[] = [];
    for (const candidate of raw.fields) {
        const field = validateField(candidate);
        if (field === null || fields.some((f) => f.name === field.name)) return null;
        fields.push(field);
    }
    if (raw.subtitle !== undefined && (typeof raw.subtitle !== 'string' || !fields.some((f) => f.name === raw.subtitle))) return null;

    return { id: raw.id, label: raw.label as string, ...(raw.plural !== undefined ? { plural: raw.plural as string } : {}), ...(raw.subtitle !== undefined ? { subtitle: raw.subtitle } : {}), fields };
}

export const builtinTypes = (): ItemType[] => (builtin as ItemType[]).map((type) => structuredClone(type));

/**
 * The types the app knows: the built-in ones, with the valid definitions of the server added and laid over them. A
 * server definition can never make a secret field of a built-in type visible: that flag stays, and a secret field it
 * leaves out is put back.
 */
export function mergeTypes(fromServer: unknown[]): ItemType[] {
    const types = new Map(builtinTypes().map((type) => [type.id, type]));
    const original = new Map(builtinTypes().map((type) => [type.id, type]));

    for (const raw of fromServer) {
        const given = validateItemType(raw);
        if (given === null) continue;
        const base = original.get(given.id);
        if (base) {
            for (const secret of base.fields.filter((f) => f.secret)) {
                const same = given.fields.find((f) => f.name === secret.name);
                if (same) same.secret = true;
                else given.fields.push(structuredClone(secret));
            }
        }
        types.set(given.id, given);
    }

    return [...types.values()];
}

export const typeById = (types: ItemType[], id: string): ItemType | undefined => types.find((type) => type.id === id);

/** Only web addresses are ever opened from an item (crypto-spec 7.7). */
export function safeUrl(value: string): string | null {
    try {
        const url = new URL(value.trim());

        return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
    } catch {
        return null;
    }
}
