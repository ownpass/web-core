import { concat, fromB64u, toB64u, utf8 } from './encoding.ts';

const subtle = globalThis.crypto.subtle;

/** WebCrypto wants a plain ArrayBuffer view, and our helpers never hand out shared memory. */
const bs = (b: Uint8Array): Uint8Array<ArrayBuffer> => b as Uint8Array<ArrayBuffer>;

export interface Kdf {
    version: number;
    algorithm: string;
    memoryKiB: number;
    iterations: number;
    parallelism: number;
    salt: string;
}

/** libsodium is most of the app's weight, so it is its own chunk and the first screen does not wait for it. */
let sodium: (typeof import('libsodium-wrappers-sumo'))['default'];
let ready: Promise<void> | undefined;

export function initCrypto(): Promise<void> {
    ready ??= import('libsodium-wrappers-sumo').then(async (module) => {
        await module.default.ready;
        sodium = module.default;
    }).catch((error: unknown) => {
        ready = undefined; // a failed download can be tried again
        throw error;
    });

    return ready;
}

/** The ranges of crypto-spec 5.1. A server cannot make a client derive with weaker or absurd settings. */
export function assertKdf(kdf: Kdf): void {
    const ok = kdf.version === 1
        && kdf.algorithm === 'argon2id'
        && Number.isInteger(kdf.memoryKiB) && kdf.memoryKiB >= 19456 && kdf.memoryKiB <= 262144
        && Number.isInteger(kdf.iterations) && kdf.iterations >= 2 && kdf.iterations <= 10
        && kdf.parallelism === 1
        && /^[0-9a-f]{32}$/.test(kdf.salt);
    if (!ok) throw new Error('The server sent key derivation settings that are not allowed.');
}

export const randomBytes = (n: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(n));

/** Argon2id of the NFKC-normalized password, 32 bytes. */
export async function argon2id(password: string, kdf: Kdf): Promise<Uint8Array> {
    assertKdf(kdf);
    await initCrypto();
    const salt = Uint8Array.from(kdf.salt.match(/../g) ?? [], (h) => parseInt(h, 16));

    return sodium.crypto_pwhash(
        32,
        utf8(password.normalize('NFKC')),
        salt,
        kdf.iterations,
        kdf.memoryKiB * 1024,
        sodium.crypto_pwhash_ALG_ARGON2ID13,
    );
}

/** HKDF-SHA256 with an empty salt, 32 bytes out. */
export async function hkdf(ikm: Uint8Array, info: string): Promise<Uint8Array> {
    const key = await subtle.importKey('raw', bs(ikm), 'HKDF', false, ['deriveBits']);
    const bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: bs(utf8(info)) }, key, 256);

    return new Uint8Array(bits);
}

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await subtle.digest('SHA-256', bs(data)));
}

/** Enc of crypto-spec 6.2. The nonce is only given by the tests. */
export async function encrypt(key: Uint8Array, plaintext: Uint8Array, aad: string, nonce: Uint8Array = randomBytes(12)): Promise<string> {
    const k = await subtle.importKey('raw', bs(key), 'AES-GCM', false, ['encrypt']);
    const body = await subtle.encrypt({ name: 'AES-GCM', iv: bs(nonce), additionalData: bs(utf8(aad)), tagLength: 128 }, k, bs(plaintext));

    return `1.${toB64u(nonce)}.${toB64u(new Uint8Array(body))}`;
}

/** Dec of crypto-spec 6.2. Throws on an unknown suite or when the tag does not verify. */
export async function decrypt(key: Uint8Array, encString: string, aad: string): Promise<Uint8Array> {
    const parts = encString.split('.');
    if (parts.length !== 3 || parts[0] !== '1') throw new Error('Unsupported encrypted value');
    const k = await subtle.importKey('raw', bs(key), 'AES-GCM', false, ['decrypt']);
    try {
        const plain = await subtle.decrypt(
            { name: 'AES-GCM', iv: bs(fromB64u(parts[1] ?? '')), additionalData: bs(utf8(aad)), tagLength: 128 },
            k,
            bs(fromB64u(parts[2] ?? '')),
        );

        return new Uint8Array(plain);
    } catch {
        throw new Error('Could not decrypt: wrong password or damaged data.');
    }
}

export async function x25519PublicKey(secretKey: Uint8Array): Promise<Uint8Array> {
    await initCrypto();

    return sodium.crypto_scalarmult_base(secretKey);
}

/** X25519. A low-order point gives an all-zero result and is refused (RFC 7748 6.1). */
export async function x25519(secretKey: Uint8Array, publicKey: Uint8Array): Promise<Uint8Array> {
    await initCrypto();
    const shared = sodium.crypto_scalarmult(secretKey, publicKey);
    if (shared.every((b) => b === 0)) throw new Error('Refused a weak public key.');

    return shared;
}

export { concat };
