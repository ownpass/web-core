import { fingerprint } from '../crypto/keys.ts';
import { fromB64u } from '../crypto/encoding.ts';

export type PinState = 'new' | 'pinned' | 'verified' | 'changed';

interface Pin {
    publicKey: string;
    verified: boolean;
}

/** Pins live on this device only, never on the server (crypto-spec 7.8.6). */
export interface PinStore {
    load(): Record<string, Pin>;
    save(pins: Record<string, Pin>): void;
}

export class LocalPinStore implements PinStore {
    constructor(private readonly accountId: string, private readonly storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage) {}

    load(): Record<string, Pin> {
        try {
            return JSON.parse(this.storage.getItem(`ownpass.pins.${this.accountId}`) ?? '{}') as Record<string, Pin>;
        } catch {
            return {};
        }
    }

    save(pins: Record<string, Pin>): void {
        this.storage.setItem(`ownpass.pins.${this.accountId}`, JSON.stringify(pins));
    }
}

export class MemoryPinStore implements PinStore {
    private pins: Record<string, Pin> = {};
    load = () => this.pins;
    save = (pins: Record<string, Pin>) => { this.pins = { ...pins }; };
}

/** Thrown when the key an account offers is not the one pinned for it. Nothing is shared with it or shown from it. */
export class PinChangedError extends Error {
    constructor(readonly accountId: string, readonly pinned: string, readonly offered: string) {
        super('The key of this account changed.');
    }
}

/** Trust on first use: the first key seen for an account is pinned, and a different one later is refused until accepted. */
export class Pins {
    private pins: Record<string, Pin>;

    constructor(private readonly store: PinStore) {
        this.pins = store.load();
    }

    state(accountId: string, publicKey: string): PinState {
        const pin = this.pins[accountId];
        if (!pin) return 'new';
        if (pin.publicKey !== publicKey) return 'changed';

        return pin.verified ? 'verified' : 'pinned';
    }

    /** Pins a key the first time it is seen. Throws when a different key is pinned already. */
    check(accountId: string, publicKey: string): PinState {
        const state = this.state(accountId, publicKey);
        if (state === 'changed') throw new PinChangedError(accountId, this.pins[accountId]?.publicKey ?? '', publicKey);
        if (state === 'new') this.set(accountId, { publicKey, verified: false });

        return state === 'new' ? 'pinned' : state;
    }

    /** The person compared the fingerprint out of band. */
    verify(accountId: string): void {
        const pin = this.pins[accountId];
        if (pin) this.set(accountId, { ...pin, verified: true });
    }

    /** The person accepted a changed key. It is pinned again and has to be verified again. */
    accept(accountId: string, publicKey: string): void {
        this.set(accountId, { publicKey, verified: false });
    }

    private set(accountId: string, pin: Pin): void {
        this.pins = { ...this.pins, [accountId]: pin };
        this.store.save(this.pins);
    }
}

export const fingerprintOf = (publicKey: string): Promise<string> => fingerprint(fromB64u(publicKey));
