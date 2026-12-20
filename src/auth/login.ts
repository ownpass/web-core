import type { ApiClient } from '../api/client.ts';
import type { Account, AccountKeys, Device, LoginResult } from '../api/types.ts';
import { fromB64u, toB64u } from '../crypto/encoding.ts';
import { aad, deriveRoot } from '../crypto/keys.ts';
import { assertKdf, decrypt, initCrypto, x25519PublicKey, type Kdf } from '../crypto/primitives.ts';

export const CLIENT_ID = 'control-panel';

/** What an unlocked session holds. It only ever lives in memory. */
export interface Unlocked {
    account: Account;
    vaultKey: Uint8Array;
    secretKey: Uint8Array;
}

/**
 * Unwraps the vault key and the private key with the key encryption key. The public key the server shows must belong
 * to the private key we just unwrapped, or the server is lying about who this account is.
 */
export async function openKeys(kek: Uint8Array, keys: AccountKeys, account: Account): Promise<Unlocked> {
    const vaultKey = await decrypt(kek, keys.protectedVaultKey, aad.vaultKey(keys.accountId));
    const secretKey = await decrypt(vaultKey, keys.encryptedPrivateKey, aad.privateKey(keys.accountId));
    if (toB64u(await x25519PublicKey(secretKey)) !== account.publicKey) throw new Error('The server sent a public key that does not match your private key.');

    return { account, vaultKey, secretKey };
}

/** A login that was left halfway, to be picked up again. It holds the key encryption key: keep it in memory only. */
export interface LoginSnapshot {
    email: string;
    kek: string;
    deviceId: string | null;
    pendingToken: string;
}

/** The steps of a login, as the screens need them. */
export type LoginSteps = Pick<LoginFlow, 'begin' | 'registerDevice' | 'resendCode' | 'activate' | 'verifyMfa'>;

export type Step =
    | { kind: 'device'; knownDeviceId: string | null }
    | { kind: 'code'; deviceId: string }
    | { kind: 'mfa' }
    | { kind: 'done'; unlocked: Unlocked };

/** Where the device token is kept between visits: the one thing that has to outlive a reload. */
export interface DeviceStore {
    get(email: string): { deviceId: string; token: string } | null;
    set(email: string, device: { deviceId: string; token: string }): void;
    clear(email: string): void;
}

export class LocalDeviceStore implements DeviceStore {
    constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage) {}

    get(email: string) {
        const raw = this.storage.getItem(this.key(email));
        if (raw === null) return null;
        try {
            const value = JSON.parse(raw) as { deviceId?: unknown; token?: unknown };

            return typeof value.deviceId === 'string' && typeof value.token === 'string' ? { deviceId: value.deviceId, token: value.token } : null;
        } catch {
            return null;
        }
    }

    set(email: string, device: { deviceId: string; token: string }): void {
        this.storage.setItem(this.key(email), JSON.stringify(device));
    }

    clear(email: string): void {
        this.storage.removeItem(this.key(email));
    }

    private key(email: string): string {
        return `ownpass.device.${email.trim().toLowerCase()}`;
    }
}

/**
 * The login of crypto-spec 5.3 as a small state machine: password, then device, then second factor. The key
 * encryption key stays in this object until the server has released the wrapped keys.
 */
export class LoginFlow {
    private email = '';
    private kek: Uint8Array | null = null;
    private deviceId: string | null = null;
    private pendingToken = '';

    constructor(private readonly api: ApiClient, private readonly devices: DeviceStore, private readonly clientId = CLIENT_ID) {}

    /** Null unless the server is waiting for a device or a second factor. */
    snapshot(): LoginSnapshot | null {
        return this.kek && this.pendingToken ? { email: this.email, kek: toB64u(this.kek), deviceId: this.deviceId, pendingToken: this.pendingToken } : null;
    }

    restore(snapshot: LoginSnapshot): void {
        this.email = snapshot.email;
        this.kek = fromB64u(snapshot.kek);
        this.deviceId = snapshot.deviceId;
        this.pendingToken = snapshot.pendingToken;
        this.api.setPending(snapshot.pendingToken);
    }

    async begin(email: string, password: string): Promise<Step> {
        await initCrypto();
        this.email = email.trim().toLowerCase();
        const { kdf } = await this.api.get<{ kdf: Kdf }>('/v1/auth/prelogin', { credential: 'none', query: { email: this.email } });
        assertKdf(kdf);
        const { authKey, kek } = await deriveRoot(password, kdf);
        this.kek = kek;

        const known = this.devices.get(this.email);
        const result = await this.api.post<LoginResult>('/v1/auth/login', {
            email: this.email, authKey: toB64u(authKey), client: this.clientId, ...(known ? { deviceToken: known.token } : {}),
        }, { credential: 'none' });

        return this.next(result, known?.deviceId ?? null);
    }

    /** A new device: the server mails a code and gives the token that proves it is this device. */
    async registerDevice(name: string): Promise<Step> {
        const made = await this.api.post<{ device: Device; deviceToken: string }>('/v1/devices', { name: name.trim() }, { credential: 'pending' });
        this.devices.set(this.email, { deviceId: made.device.id, token: made.deviceToken });
        this.deviceId = made.device.id;

        return { kind: 'code', deviceId: made.device.id };
    }

    async resendCode(deviceId: string): Promise<void> {
        await this.api.post(`/v1/devices/${deviceId}/code`, undefined, { credential: 'pending' });
    }

    async activate(deviceId: string, code: string): Promise<Step> {
        const result = await this.api.post<LoginResult>(`/v1/devices/${deviceId}/activate`, { code: code.trim() }, { credential: 'pending' });

        return this.next(result, deviceId);
    }

    async verifyMfa(code: string): Promise<Step> {
        const result = await this.api.post<LoginResult>('/v1/auth/mfa', { code: code.trim() }, { credential: 'pending' });

        return this.next(result, this.deviceId);
    }

    private async next(result: LoginResult, knownDeviceId: string | null): Promise<Step> {
        this.deviceId = knownDeviceId;
        this.pendingToken = result.status === 'authenticated' ? '' : result.pendingToken;
        if (result.status === 'device_required') {
            this.api.setPending(result.pendingToken);

            return { kind: 'device', knownDeviceId };
        }
        if (result.status === 'mfa_required') {
            this.api.setPending(result.pendingToken);

            return { kind: 'mfa' };
        }

        const kek = this.kek;
        if (kek === null) throw new Error('Log in again.');
        const unlocked = await openKeys(kek, result.keys, result.account);
        this.kek = null;
        this.api.setSession(result.session);

        return { kind: 'done', unlocked };
    }
}
