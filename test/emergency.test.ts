import { beforeEach, describe, expect, it } from 'vitest';
import { Emergency } from '../src/vault/emergency.ts';
import { MemoryPinStore, PinChangedError, Pins } from '../src/vault/pins.ts';
import { toB64u } from '../src/crypto/encoding.ts';
import { randomBytes, x25519PublicKey } from '../src/crypto/primitives.ts';
import { FakeVaultServer, makeUser, type TestUser } from '../src/testing/fakeVaultServer.ts';

let ann: TestUser;
let bob: TestUser;
let server: FakeVaultServer;
let bobPins: Pins;

const emergencyOf = (user: TestUser, pins: Pins = new Pins(new MemoryPinStore())) => new Emergency(server.client(user), user.unlocked, pins);
const received = async () => (await emergencyOf(bob).list()).received[0]!;

beforeEach(async () => {
    [ann, bob] = await Promise.all([makeUser('ann'), makeUser('bob')]);
    server = new FakeVaultServer([ann, bob]);
    bobPins = new Pins(new MemoryPinStore());
    const vault = server.vault(ann);
    await vault.create('note', 'Funeral', { text: 'no flowers' });
    await vault.create('note', 'Bank', { text: 'account 12' });
});

describe('Emergency.add', () => {
    it('marks the key of the contact as verified', async () => {
        const pins = new Pins(new MemoryPinStore());
        const { id, publicKey } = bob.unlocked.account;

        await emergencyOf(ann, pins).add({ id, publicKey }, 14, 'proof');

        expect(pins.state(id, publicKey)).toBe('verified');
    });

    it('refuses a key that differs from the pinned one', async () => {
        const pins = new Pins(new MemoryPinStore());
        const { id } = bob.unlocked.account;
        pins.check(id, 'the key seen before');

        const result = emergencyOf(ann, pins).add({ id, publicKey: bob.unlocked.account.publicKey }, 14, 'proof');

        await expect(result).rejects.toThrow(PinChangedError);
        expect(server.grants).toEqual([]);
    });
});

describe('Emergency.open', () => {
    beforeEach(async () => {
        const { id, publicKey } = bob.unlocked.account;
        await emergencyOf(ann).add({ id, publicKey }, 14, 'proof');
        server.grants[0]!.status = 'released';
    });

    it('decrypts the records of the owner, sorted by name and read only', async () => {
        const opened = await emergencyOf(bob, bobPins).open(await received());

        expect(opened.items.map((i) => [i.name, i.fields.text, i.access])).toEqual([['Bank', 'account 12', 'view'], ['Funeral', 'no flowers', 'view']]);
        expect(opened.unreadable).toBe(0);
    });

    it('counts a damaged record and shows the rest', async () => {
        [...server.records.values()][0]!.data = '1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA';

        const opened = await emergencyOf(bob, bobPins).open(await received());

        expect([opened.items.length, opened.unreadable]).toEqual([1, 1]);
    });

    it('stops when the key of the owner is not the pinned one', async () => {
        bobPins.check(ann.unlocked.account.id, ann.unlocked.account.publicKey);
        server.forgedKeys.set(ann.unlocked.account.id, toB64u(await x25519PublicKey(randomBytes(32))));

        const result = emergencyOf(bob, bobPins).open(await received());

        await expect(result).rejects.toThrow(PinChangedError);
    });
});
