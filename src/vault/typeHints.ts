import type { ItemType } from './itemTypes.ts';

/**
 * Other words people use for the built-in types, so searching "website" finds Login and "router" finds Wi-Fi. They
 * live in the client: the server's item type format has no place for them, and they are not secret.
 */
export const ALIASES: Record<string, string[]> = {
    login: ['website', 'site', 'account', 'password', 'sign in', 'username', 'web'],
    mfa: ['authenticator', 'mfa', 'multi-factor', 'totp', 'one-time code', 'otp', '2fa', 'two-factor', 'two-step', '2-step verification'],
    note: ['text', 'memo', 'document', 'secure note'],
    card: ['credit card', 'debit card', 'bank card', 'visa', 'mastercard', 'payment'],
    loyalty: ['shop', 'store', 'points', 'membership', 'barcode', 'rewards', 'customer card'],
    licence: ['license', 'software', 'product key', 'serial'],
    wifi: ['wi-fi', 'wireless', 'network', 'router', 'internet'],
    identity: ['passport', 'id', 'id card', 'driving licence', 'driver license', 'document'],
    bank: ['iban', 'account number', 'savings', 'checking'],
    contact: ['person', 'address book', 'phone', 'address'],
    recovery: ['backup codes', 'recovery key', 'reset code'],
    ssh: ['key', 'private key', 'server', 'terminal', 'git'],
    api: ['token', 'access key', 'developer', 'secret key'],
    database: ['db', 'sql', 'mysql', 'postgres', 'mongo'],
    email: ['mail', 'smtp', 'imap', 'inbox'],
    subscription: ['renewal', 'membership', 'plan', 'streaming'],
    crypto: ['wallet', 'seed phrase', 'bitcoin', 'ethereum', 'recovery phrase'],
};

/** The types most people want first, in this order. */
export const POPULAR = ['login', 'note', 'card', 'wifi', 'loyalty', 'mfa'];

export interface TypeMatch {
    matches: boolean;
    /** Why a type matched when its own name did not: an alias, or one of its fields. */
    via: string | null;
}

/** Every word has to match the name, an alias or a field label. The name wins over the other two as the reason. */
export function matchType(type: ItemType, words: string[]): TypeMatch {
    let via: string | null = null;
    const names = `${type.label} ${type.plural ?? ''}`.toLowerCase();
    for (const word of words) {
        if (names.includes(word)) continue;
        const alias = (ALIASES[type.id] ?? []).find((a) => a.includes(word));
        if (alias) {
            via ??= `Also called ${alias}`;
            continue;
        }
        const field = type.fields.find((f) => f.label.toLowerCase().includes(word));
        if (field) {
            via ??= `Has a ${field.label.toLowerCase()} field`;
            continue;
        }

        return { matches: false, via: null };
    }

    return { matches: true, via };
}
