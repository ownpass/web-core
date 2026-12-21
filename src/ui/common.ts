import { html, type TemplateResult } from 'lit';
import { ApiError } from '../api/client';
import type { AccountKeys } from '../api/types';
import { toB64u } from '../crypto/encoding';
import { deriveRoot } from '../crypto/keys';
import { assertKdf, initCrypto } from '../crypto/primitives';
import { api } from './context';

export function errorText(e: unknown, fallback = 'That did not work. Try again.'): string {
    if (e instanceof ApiError) {
        if (e.code === 'rate_limited') return 'Too many attempts. Wait a moment and try again.';
        if (e.status === 401) return 'That password or code is not right.';
        if (e.errors.length) return e.errors.map((x) => x.message).join(' ');

        return e.message;
    }

    return e instanceof Error ? e.message : fallback;
}

/** The proof the server wants for sensitive changes: the authKey made from the current master password. */
export async function authProof(password: string): Promise<string> {
    await initCrypto();
    const keys = await api.get<AccountKeys>('/v1/account/keys');
    assertKdf(keys.kdf);

    return toB64u((await deriveRoot(password, keys.kdf)).authKey);
}

/** The title of a page. The action, if any, must carry `slot="action"`. */
export const pageHead = (title: string, action?: TemplateResult, text?: string): TemplateResult => html`<op-page-head flush sticky heading=${title}>${text ?? ''}${action ?? ''}</op-page-head>`;

export const longDate = (iso: string): string => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

export const formValues = (event: Event): Record<string, string> => {
    event.preventDefault();

    return Object.fromEntries([...new FormData(event.target as HTMLFormElement).entries()].map(([k, v]) => [k, String(v)]));
};

export const MIN_PASSWORD = 10;
