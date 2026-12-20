const subtle = globalThis.crypto.subtle;

export interface TotpOptions {
    key: Uint8Array;
    digits: number;
    period: number;
}

function base32(text: string): Uint8Array | null {
    const clean = text.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
    if (!/^[A-Z2-7]{16,}$/.test(clean)) return null;
    const bytes: number[] = [];
    let buffer = 0;
    let bits = 0;
    for (const c of clean) {
        buffer = ((buffer << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c)) & 0xfff;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            bytes.push((buffer >> bits) & 0xff);
        }
    }

    return Uint8Array.from(bytes);
}

/** Takes a setup key, or the otpauth:// address behind a QR code. Null when it is neither (RFC 6238, SHA-1 only). */
export function parseTotp(value: string): TotpOptions | null {
    let text = value.trim();
    let digits = 6;
    let period = 30;
    if (/^otpauth:/i.test(text)) {
        if (!/^otpauth:\/\/totp\//i.test(text)) return null;
        const query = new URLSearchParams(text.split('?')[1] ?? '');
        if ((query.get('algorithm') ?? 'SHA1').toUpperCase() !== 'SHA1') return null;
        digits = Number(query.get('digits') ?? 6);
        period = Number(query.get('period') ?? 30);
        if (![6, 7, 8].includes(digits) || !(period > 0)) return null;
        text = query.get('secret') ?? '';
    }
    const key = base32(text);

    return key ? { key, digits, period } : null;
}

/** The code for a moment in milliseconds, and how many seconds it stays valid. */
export async function totpCode(value: string, now: number): Promise<{ code: string; left: number } | null> {
    const options = parseTotp(value);
    if (!options) return null;
    const seconds = Math.floor(now / 1000);
    const counter = new Uint8Array(8);
    new DataView(counter.buffer).setUint32(4, Math.floor(seconds / options.period));
    const key = await subtle.importKey('raw', options.key as Uint8Array<ArrayBuffer>, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const hash = new Uint8Array(await subtle.sign('HMAC', key, counter));
    const offset = (hash[19] ?? 0) & 15;
    const number = (new DataView(hash.buffer).getUint32(offset) & 0x7fffffff) % 10 ** options.digits;

    return { code: String(number).padStart(options.digits, '0'), left: options.period - (seconds % options.period) };
}
