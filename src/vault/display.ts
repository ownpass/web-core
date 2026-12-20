export interface GeneratorOptions {
    length: number;
    lowercase: boolean;
    uppercase: boolean;
    digits: boolean;
    symbols: boolean;
}

/** A password from a secure random source. Bytes that would favour some characters are thrown away. */
export function generatePassword(options: GeneratorOptions): string {
    const chars = (options.lowercase ? 'abcdefghijklmnopqrstuvwxyz' : '') + (options.uppercase ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' : '')
        + (options.digits ? '0123456789' : '') + (options.symbols ? '!@#$%^&*()' : '');
    let result = '';
    const byte = new Uint8Array(1);
    while (chars !== '' && result.length < options.length) {
        globalThis.crypto.getRandomValues(byte);
        const value = byte[0] ?? 0;
        if (value < 256 - (256 % chars.length)) result += chars[value % chars.length];
    }

    return result;
}

export type Strength = 'Weak' | 'Fair' | 'Strong';

/** A rough estimate, good enough to flag short or one-word passwords. */
export function strength(password: string): Strength {
    const pool = (/[a-z]/.test(password) ? 26 : 0) + (/[A-Z]/.test(password) ? 26 : 0) + (/\d/.test(password) ? 10 : 0) + (/[^a-zA-Z\d]/.test(password) ? 10 : 0);
    const bits = password.length * Math.log2(pool || 1);

    return rate(bits);
}

export function rate(bits: number): Strength {
    return bits < 60 ? 'Weak' : bits < 90 ? 'Fair' : 'Strong';
}

/** Days from `today` to a date such as 2027-01-31. Negative when it has passed. */
export function daysUntil(value: string, today = new Date()): number {
    const [year, month, day] = value.split('-').map(Number);

    return Math.round((new Date(year ?? 0, (month ?? 1) - 1, day ?? 1).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86400000);
}

const dayCount = (days: number): string => (days === 1 ? '1 day' : `${days} days`);

export function expiryText(label: string, days: number): string {
    const renews = /renew/i.test(label);
    if (days < 0) return renews ? `Renewal was due ${dayCount(-days)} ago` : `Expired ${dayCount(-days)} ago`;
    if (days === 0) return renews ? 'Renews today' : 'Expires today';

    return `${renews ? 'Renews in' : 'Expires in'} ${dayCount(days)}`;
}
