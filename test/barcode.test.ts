import { describe, expect, it } from 'vitest';
import { drawing, isEan13, type Drawing } from '../src/vault/barcode.ts';

const widths = (value: Drawing | null) => (value?.kind === 'bars' ? value.widths : '');
const modules = (value: Drawing | null) => [...widths(value)].reduce((sum, w) => sum + Number(w), 0);

describe('isEan13', () => {
    it('checks the check digit', () => {
        const good = isEan13('4006381333931');
        const bad = isEan13('4006381333932');

        expect(good).toBe(true);
        expect(bad).toBe(false);
    });
});

describe('drawing', () => {
    it('draws a valid EAN-13 number in 95 modules', () => {
        const result = drawing('4006381 333931', 'Automatic');

        expect(modules(result)).toBe(95);
        expect(widths(result).startsWith('111')).toBe(true);
        expect(widths(result).endsWith('111')).toBe(true);
    });

    it('draws a 12 digit UPC-A number as EAN-13 with a leading zero', () => {
        const upc = drawing('036000291452', 'EAN-13 or UPC-A');

        const ean = drawing('0036000291452', 'EAN-13 or UPC-A');

        expect(upc).toEqual(ean);
    });

    it('refuses a wrong number as EAN-13', () => {
        const result = drawing('4006381333932', 'EAN-13 or UPC-A');

        expect(result).toBeNull();
    });

    it('packs pairs of digits into one Code 128 symbol', () => {
        const result = drawing('1234', 'Code 128');

        // Start C, two pairs and the check symbol of 11 modules each, then the stop mark of 13.
        expect(modules(result)).toBe(4 * 11 + 13);
        expect(widths(result).startsWith('211232')).toBe(true);
        expect(widths(result).endsWith('2331112')).toBe(true);
    });

    it('uses one Code 128 symbol for each character of other text', () => {
        const result = drawing('AB1', 'Automatic');

        expect(modules(result)).toBe(5 * 11 + 13);
        expect(widths(result).startsWith('211214')).toBe(true);
    });

    it('draws a square QR code', () => {
        const result = drawing('1234', 'QR code');
        const rows = result?.kind === 'qr' ? result.modules : [];

        expect(rows).toHaveLength(21);
        expect(rows.every((row) => row.length === 21)).toBe(true);
        expect(rows[0]?.slice(0, 7).every(Boolean)).toBe(true);
    });

    it.each(['', 'é', '1'.repeat(41)])('draws nothing for "%s"', (number) => {
        const result = drawing(number, 'Automatic');

        expect(result).toBeNull();
    });
});
