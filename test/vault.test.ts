import { describe, expect, it } from 'vitest';
import { daysUntil, expiryText, generatePassword, strength } from '../src/vault/display.ts';
import { builtinTypes, mergeTypes, safeUrl, validateItemType } from '../src/vault/itemTypes.ts';
import { parseTotp, totpCode } from '../src/vault/totp.ts';

describe('totp', () => {
    it('matches the RFC 6238 test vector for SHA-1', async () => {
        const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

        const result = await totpCode(`otpauth://totp/x?secret=${secret}&digits=8`, 59_000);

        expect(result).toEqual({ code: '94287082', left: 1 });
    });

    it('refuses what is not a setup key', () => {
        expect(parseTotp('hello')).toBeNull();
        expect(parseTotp('otpauth://totp/x?secret=GEZDGNBVGY3TQOJQ&algorithm=SHA256')).toBeNull();
        expect(parseTotp('otpauth://hotp/x?secret=GEZDGNBVGY3TQOJQ')).toBeNull();
    });
});

describe('item types', () => {
    const good = { id: 'server', label: 'Server', fields: [{ name: 'host', label: 'Host' }, { name: 'pass', label: 'Password', secret: true }], subtitle: 'host' };

    it('accepts a valid definition', () => {
        expect(validateItemType(good)).toMatchObject({ id: 'server', subtitle: 'host' });
    });

    it.each([
        ['an unknown property', { ...good, html: '<b>' }],
        ['an unknown flag', { ...good, fields: [{ name: 'host', label: 'Host', evil: true }] }],
        ['a flag that is not a boolean', { ...good, fields: [{ name: 'host', label: 'Host', secret: 'yes' }] }],
        ['a bad id', { ...good, id: 'Server!' }],
        ['a duplicate field name', { ...good, fields: [{ name: 'a', label: 'A' }, { name: 'a', label: 'B' }] }],
        ['a subtitle that names no field', { ...good, subtitle: 'missing' }],
        ['no fields', { ...good, fields: [] }],
        ['an unknown field kind', { ...good, fields: [{ name: 'a', label: 'A', type: 'script' }] }],
    ])('drops a definition with %s', (_name, definition) => {
        expect(validateItemType(definition)).toBeNull();
    });

    it('adds valid server types to the built-in ones and ignores invalid ones', () => {
        const merged = mergeTypes([good, { id: 'broken' }]);

        expect(merged.map((t) => t.id)).toContain('server');
        expect(merged.map((t) => t.id)).not.toContain('broken');
        expect(merged.length).toBe(builtinTypes().length + 1);
    });

    it('does not let the server make a secret field of a built-in type visible', () => {
        const hostile = { id: 'login', label: 'Login', fields: [{ name: 'password', label: 'Password', secret: false }, { name: 'username', label: 'User' }] };

        const login = mergeTypes([hostile]).find((t) => t.id === 'login');

        expect(login?.fields.find((f) => f.name === 'password')?.secret).toBe(true);
        expect(login?.fields.find((f) => f.name === 'otp')?.secret).toBe(true);
    });

    it('opens only http and https addresses', () => {
        expect(safeUrl('https://example.com/a')).toBe('https://example.com/a');
        expect(safeUrl('javascript:alert(1)')).toBeNull();
        expect(safeUrl('ftp://example.com')).toBeNull();
        expect(safeUrl('not a url')).toBeNull();
    });
});

describe('display helpers', () => {
    it('generates a password of the requested length from the chosen sets only', () => {
        const password = generatePassword({ length: 32, lowercase: false, uppercase: false, digits: true, symbols: false });

        expect(password).toMatch(/^[0-9]{32}$/);
        expect(generatePassword({ length: 10, lowercase: false, uppercase: false, digits: false, symbols: false })).toBe('');
    });

    it('rates passwords', () => {
        expect(strength('sunshine')).toBe('Weak');
        expect(strength('T4$kd9Wn!pQe2Ly')).toBe('Strong');
    });

    it('counts days and words the expiry', () => {
        const today = new Date(2026, 11, 19);

        expect(daysUntil('2026-12-31', today)).toBe(12);
        expect(daysUntil('2026-12-18', today)).toBe(-1);
        expect(expiryText('Expires', 12)).toBe('Expires in 12 days');
        expect(expiryText('Renewal date', -5)).toBe('Renewal was due 5 days ago');
        expect(expiryText('Expires', 0)).toBe('Expires today');
    });
});
