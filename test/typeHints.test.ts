import { describe, expect, it } from 'vitest';
import { builtinTypes, typeById } from '../src/vault/itemTypes.ts';
import { matchType } from '../src/vault/typeHints.ts';

const login = typeById(builtinTypes(), 'login')!;

describe('matchType', () => {
    it('matches the name without giving a reason', () => {
        const result = matchType(login, ['log']);

        expect(result).toEqual({ matches: true, via: null });
    });

    it('matches an alias and says which', () => {
        const result = matchType(login, ['website']);

        expect(result).toEqual({ matches: true, via: 'Also called website' });
    });

    it('needs every word to match', () => {
        const result = matchType(login, ['login', 'zzz']);

        expect(result).toEqual({ matches: false, via: null });
    });
});
