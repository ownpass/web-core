import { afterEach, describe, expect, it, vi } from 'vitest';
import { EFF_WORDS } from '../src/vault/effWords.ts';
import { sentencePassphrase, wordPassphrase } from '../src/vault/passphrase.ts';

afterEach(() => vi.restoreAllMocks());

const options = { words: 5, separator: ' ', capitalize: false, number: false };

describe('EFF_WORDS', () => {
    it('is the whole long list without duplicates', () => {
        const unique = new Set(EFF_WORDS).size;

        expect(EFF_WORDS).toHaveLength(7776);
        expect(unique).toBe(7776);
    });
});

describe('wordPassphrase', () => {
    it('picks the asked number of words from the list', () => {
        const result = wordPassphrase(options);
        const words = result.text.split(' ');

        expect(words).toHaveLength(5);
        expect(words.every((w) => EFF_WORDS.includes(w))).toBe(true);
        expect(result.bits).toBeCloseTo(5 * Math.log2(7776));
    });

    it('capitalizes every word and puts one digit behind one of them', () => {
        const result = wordPassphrase({ ...options, capitalize: true, number: true });
        const words = result.text.split(' ');

        expect(words.every((w) => /^[A-Z]/.test(w))).toBe(true);
        expect(words.filter((w) => /\d$/.test(w))).toHaveLength(1);
        expect(result.bits).toBeCloseTo(5 * Math.log2(7776) + Math.log2(50));
    });

    it('throws away random values that would favour some words', () => {
        const values = [2 ** 32 - 1, 1];
        const random = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
            (array as unknown as Uint32Array)[0] = values.shift() ?? 0;

            return array;
        });

        const result = wordPassphrase({ ...options, words: 1 });

        expect(result.text).toBe(EFF_WORDS[1]);
        expect(random).toHaveBeenCalledTimes(2);
    });
});

describe('sentencePassphrase', () => {
    it('writes the asked number of sentences', () => {
        const sentence = '([2-9]|[1-9]\\d) [a-z]+ [a-z]+ [a-z]+ ([2-9]|[1-9]\\d) [a-z]+ [a-z]+ [a-z]+\\.';

        const result = sentencePassphrase(2);

        expect(result.text).toMatch(new RegExp(`^${sentence} ${sentence}$`));
        expect(result.bits).toBeGreaterThan(sentencePassphrase(1).bits);
    });
});
