import type { Kdf } from '../crypto/primitives.ts';
import type { Session } from './client.ts';

export interface Account {
    id: string;
    name: string;
    email: string;
    role: 'user' | 'admin';
    status: 'active' | 'invited' | 'inactive';
    mfaEnabled: boolean;
    /** Missing on a server without the setting, which means on. */
    websiteIcons?: boolean;
    publicKey: string;
    createdAt: string;
}

export interface AccountKeys {
    accountId: string;
    kdf: Kdf;
    protectedVaultKey: string;
    publicKey: string;
    encryptedPrivateKey: string;
}

export interface ServerInfo {
    name: string;
    version: string;
    apiVersion: number;
    setupRequired: boolean;
    registration: 'invitation';
    cryptoSuite: number;
    /** Whether the server fetches website icons. Absent on servers from before it did. */
    icons?: boolean;
    /** Whether trusted contacts are offered. Absent on servers from before they existed. */
    emergencyAccess?: boolean;
    limits: { maxKeyLength: number; maxDataLength: number; tombstoneRetentionDays: number };
}

export type LoginResult =
    | { status: 'authenticated'; session: Session; account: Account; keys: AccountKeys }
    | { status: 'device_required'; pendingToken: string; pendingTokenExpiresAt: string }
    | { status: 'mfa_required'; pendingToken: string; pendingTokenExpiresAt: string };

export interface Device {
    id: string;
    name: string;
    description?: string;
    clientId: string;
    active: boolean;
    current: boolean;
    createdAt: string;
    lastSeenAt?: string | null;
}
