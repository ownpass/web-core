import { fromUtf8, utf8 } from './encoding.ts';

/** The decrypted content of a record (crypto-spec 7.2). Unknown keys are kept when a record is rewritten. */
export interface Payload {
    v: number;
    type: string;
    name: string;
    fields: Record<string, string>;
    [extra: string]: unknown;
}

/** UTF-8 JSON followed by spaces up to a multiple of 256 bytes. */
export function padPayload(payload: Payload): Uint8Array {
    return padBytes(JSON.stringify(payload));
}

export function padBytes(text: string): Uint8Array {
    const json = utf8(text);
    const size = Math.max(256, Math.ceil(json.length / 256) * 256);
    const out = new Uint8Array(size).fill(0x20);
    out.set(json);

    return out;
}

export function parsePayload(bytes: Uint8Array): Payload {
    const value: unknown = JSON.parse(fromUtf8(bytes));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Not a record');
    const p = value as Record<string, unknown>;
    if (p.v !== 1) throw new Error('This record was written by a newer version of OwnPass.');
    if (typeof p.type !== 'string' || typeof p.name !== 'string' || typeof p.fields !== 'object' || p.fields === null) throw new Error('Damaged record');

    return value as Payload;
}
