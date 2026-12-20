/** Byte and text encodings used by the OwnPass formats. */

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

export const utf8 = (text: string): Uint8Array => enc.encode(text);
export const fromUtf8 = (bytes: Uint8Array): string => dec.decode(bytes);

export function toB64u(bytes: Uint8Array): string {
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);

    return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function fromB64u(text: string): Uint8Array {
    if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('Not base64url');
    const padded = text.replaceAll('-', '+').replaceAll('_', '/') + '==='.slice((text.length + 3) % 4);
    const binary = atob(padded);

    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export function fromHex(text: string): Uint8Array {
    if (!/^([0-9a-f]{2})*$/i.test(text)) throw new Error('Not hex');

    return Uint8Array.from(text.match(/../g) ?? [], (h) => parseInt(h, 16));
}

export function concat(...parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const p of parts) {
        out.set(p, offset);
        offset += p.length;
    }

    return out;
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function toBase32(bytes: Uint8Array): string {
    let bits = '';
    for (const b of bytes) bits += b.toString(2).padStart(8, '0');
    let out = '';
    for (let i = 0; i < bits.length; i += 5) out += BASE32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];

    return out;
}

/** Decodes RFC 4648 base32 and rejects characters outside the alphabet and non-zero trailing bits. */
export function fromBase32(text: string, byteLength: number): Uint8Array {
    let bits = '';
    for (const ch of text) {
        const value = BASE32.indexOf(ch);
        if (value < 0) throw new Error('Not base32');
        bits += value.toString(2).padStart(5, '0');
    }
    if (bits.length < byteLength * 8 || /1/.test(bits.slice(byteLength * 8))) throw new Error('Not the right length');

    return Uint8Array.from(bits.slice(0, byteLength * 8).match(/.{8}/g) ?? [], (b) => parseInt(b, 2));
}
