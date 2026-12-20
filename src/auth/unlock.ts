import type { ApiClient } from '../api/client.ts';
import type { Account, AccountKeys } from '../api/types.ts';
import { deriveRoot } from '../crypto/keys.ts';
import { assertKdf, initCrypto } from '../crypto/primitives.ts';
import { openKeys, type Unlocked } from './login.ts';

/**
 * Unlocks again after a lock, with the server session still alive. The password is checked here, on the device,
 * against the wrapped keys: a wrong one simply fails to decrypt them.
 */
export async function unlockVault(api: ApiClient, account: Account, password: string): Promise<Unlocked> {
    await initCrypto();
    const keys = await api.get<AccountKeys>('/v1/account/keys');
    assertKdf(keys.kdf);
    const { kek } = await deriveRoot(password, keys.kdf);
    try {
        return await openKeys(kek, keys, account);
    } catch {
        throw new Error('That password is not right.');
    }
}
