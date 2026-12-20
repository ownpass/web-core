import type { ApiClient } from '../api/client.ts';
import { toB64u } from '../crypto/encoding.ts';
import { aad, deriveRecovery, parseRecoveryKey, passwordChange } from '../crypto/keys.ts';
import { decrypt, initCrypto } from '../crypto/primitives.ts';

export interface RecoveryProof {
    email: string;
    accountId: string;
    recoveryAuthKey: string;
    vaultKey: Uint8Array;
}

/** Step one (crypto-spec 5.6): prove the recovery key and get the vault key back out of it. */
export async function proveRecoveryKey(api: ApiClient, email: string, recoveryKeyText: string): Promise<RecoveryProof> {
    await initCrypto();
    const normalized = email.trim().toLowerCase();
    const { recoveryAuthKey, recoveryKek } = await deriveRecovery(await parseRecoveryKey(recoveryKeyText));
    const proof = toB64u(recoveryAuthKey);
    const answer = await api.post<{ accountId: string; recoveryProtectedVaultKey: string }>('/v1/auth/recovery', { email: normalized, recoveryAuthKey: proof }, { credential: 'none' });
    const vaultKey = await decrypt(recoveryKek, answer.recoveryProtectedVaultKey, aad.recoveryVaultKey(answer.accountId));

    return { email: normalized, accountId: answer.accountId, recoveryAuthKey: proof, vaultKey };
}

/** Step two: a new password around the same vault key. Everything in the vault stays readable. */
export async function resetPassword(api: ApiClient, proof: RecoveryProof, newPassword: string, mfaCode?: string): Promise<void> {
    const change = await passwordChange(proof.accountId, proof.vaultKey, newPassword);
    await api.post('/v1/auth/recovery/reset', {
        email: proof.email, recoveryAuthKey: proof.recoveryAuthKey, ...(mfaCode ? { mfaCode: mfaCode.trim() } : {}), ...change,
    }, { credential: 'none' });
}
