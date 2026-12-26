import type { ApiClient } from '../api/client.ts';
import type { Account, ServerInfo } from '../api/types.ts';
import { safeUrl } from './itemTypes.ts';

/** The domain whose icon belongs to a website field. A bare host such as "example.com" counts. */
export function iconDomain(value: string): string | null {
    const text = value.trim();
    if (text === '' || /\s/.test(text)) return null;
    const url = safeUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    const host = url ? new URL(url).hostname : '';

    // The server only asks public names, so anything else is not worth telling it.
    return /\.[a-z][a-z0-9-]+$/.test(host) ? host : null;
}

interface IconAnswer {
    icon: { type: string; data: string } | null;
}

const PARALLEL = 4;

/**
 * Website icons, fetched by the OwnPass server. They are kept in memory only, since stored icons would tell what is
 * in the vault. Make a new one after a login.
 */
export class SiteIcons {
    private readonly found = new Map<string, Promise<string | null>>();
    private enabled: Promise<boolean> | null = null;
    private running = 0;
    private readonly waiting: (() => void)[] = [];

    constructor(private readonly api: ApiClient) {}

    /** A data URL of the icon, or null when the website has none or the server does not do icons. */
    load(url: string): Promise<string | null> {
        const domain = iconDomain(url);
        if (domain === null) return Promise.resolve(null);
        let icon = this.found.get(domain);
        if (!icon) {
            icon = this.fetch(domain);
            this.found.set(domain, icon);
        }

        return icon;
    }

    /** The server does icons, and the account did not turn them off. When unsure, no domain is told. */
    private async wanted(): Promise<boolean> {
        try {
            const info = await this.api.get<ServerInfo>('/v1/server', { credential: 'none' });
            if (info.icons !== true) return false;

            return (await this.api.get<Account>('/v1/account')).websiteIcons !== false;
        } catch {
            return false;
        }
    }

    private async fetch(domain: string): Promise<string | null> {
        this.enabled ??= this.wanted();
        if (!await this.enabled) return null;

        if (this.running >= PARALLEL) await new Promise<void>((resolve) => this.waiting.push(resolve));
        else this.running++;
        try {
            const { icon } = await this.api.post<IconAnswer>('/v1/icons', { domain });

            return icon ? `data:${icon.type};base64,${icon.data}` : null;
        } catch {
            return null;
        } finally {
            // The place goes to the next one in line, if there is one.
            const next = this.waiting.shift();
            if (next) next();
            else this.running--;
        }
    }
}
