import type { ApiClient } from '../api/client.ts';
import type { ServerInfo } from '../api/types.ts';
import { createAccount } from '../crypto/keys.ts';
import { initCrypto } from '../crypto/primitives.ts';

export interface Invitation {
    name: string;
    email: string;
    role: 'user' | 'admin';
}

export const serverInfo = (api: ApiClient) => api.get<ServerInfo>('/v1/server', { credential: 'none' });

export const lookupInvitation = (api: ApiClient, token: string) =>
    api.get<Invitation>('/v1/auth/invitation', { credential: 'none', query: { token } });

/** Creates the account on the server. The returned text is the recovery key, and it is shown to the person only once. */
export async function register(api: ApiClient, email: string, name: string, password: string, invitationToken?: string): Promise<string> {
    await initCrypto();
    const made = await createAccount(email.trim().toLowerCase(), name.trim(), password, invitationToken);
    await api.post('/v1/auth/register', made.body, { credential: 'none' });

    return made.recoveryKeyText;
}
