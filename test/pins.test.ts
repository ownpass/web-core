import { describe, expect, it } from 'vitest';
import { LocalPinStore, MemoryPinStore, PinChangedError, Pins } from '../src/vault/pins.ts';

const memoryStorage = () => {
    const items = new Map<string, string>();

    return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) };
};

describe('Pins.check', () => {
    it('pins the first key seen for an account', () => {
        const pins = new Pins(new MemoryPinStore());

        const state = pins.check('ann', 'key-1');

        expect(state).toBe('pinned');
        expect(pins.state('ann', 'key-1')).toBe('pinned');
    });

    it('refuses a different key and keeps the pinned one', () => {
        const pins = new Pins(new MemoryPinStore());
        pins.check('ann', 'key-1');

        const attempt = () => pins.check('ann', 'key-2');

        expect(attempt).toThrow(PinChangedError);
        expect(pins.state('ann', 'key-1')).toBe('pinned');
    });
});

describe('Pins.verify and Pins.accept', () => {
    it('marks a compared key as verified', () => {
        const pins = new Pins(new MemoryPinStore());
        pins.check('ann', 'key-1');

        pins.verify('ann');

        expect(pins.state('ann', 'key-1')).toBe('verified');
    });

    it('does not create a pin by verifying an unknown account', () => {
        const pins = new Pins(new MemoryPinStore());

        pins.verify('ann');

        expect(pins.state('ann', 'key-1')).toBe('new');
    });

    it('pins an accepted new key as not verified', () => {
        const pins = new Pins(new MemoryPinStore());
        pins.check('ann', 'key-1');
        pins.verify('ann');

        pins.accept('ann', 'key-2');

        expect(pins.state('ann', 'key-2')).toBe('pinned');
    });
});

describe('LocalPinStore', () => {
    it('remembers pins for the same account only', () => {
        const storage = memoryStorage();
        new Pins(new LocalPinStore('me', storage)).check('ann', 'key-1');

        const mine = new Pins(new LocalPinStore('me', storage));
        const other = new Pins(new LocalPinStore('someone-else', storage));

        expect(mine.state('ann', 'key-1')).toBe('pinned');
        expect(other.state('ann', 'key-1')).toBe('new');
    });

    it('starts empty when the stored text is damaged', () => {
        const storage = memoryStorage();
        storage.setItem('ownpass.pins.me', '{not json');

        const loaded = new LocalPinStore('me', storage).load();

        expect(loaded).toEqual({});
    });
});
