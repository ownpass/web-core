
interface Stored {
    body: Record<string, any>;
    mfa: boolean;
    activeDevices: Set<string>;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string) => json(status, { type: 'about:blank', title: code, status, code });

/** Just enough of the server's auth endpoints to run the client against, answering like openapi.yaml of ownpass/spec. */
export class FakeServer {
    accounts = new Map<string, Stored>();
    log: string[] = [];
    refreshes = 0;
    accessToken = 'access-0'.padEnd(40, '0');
    private deviceTokens = new Map<string, string>();
    private nextDevice = 1;
    mfaCode = '123456';
    activationCode = '4242';

    fetch = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const target = new URL(String(url), 'http://x');
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const bearer = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? null;
        this.log.push(`${method} ${target.pathname}`);

        if (target.pathname === '/v1/auth/register') {
            this.accounts.set(body.email, { body, mfa: false, activeDevices: new Set() });

            return json(201, {});
        }
        if (target.pathname === '/v1/auth/prelogin') {
            const stored = this.accounts.get(target.searchParams.get('email') ?? '');

            return json(200, { kdf: stored?.body.kdf ?? { version: 1, algorithm: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1, salt: '00'.repeat(16) } });
        }
        if (target.pathname === '/v1/auth/login') return this.login(body);
        if (target.pathname === '/v1/devices') {
            if (bearer !== 'pending-device') return problem(401, 'unauthorized');
            const id = `device-${this.nextDevice++}`;
            this.deviceTokens.set(id, `token-${id}`.padEnd(40, 'x'));

            return json(201, { device: { id, name: body.name, clientId: 'control-panel', active: false, current: true, createdAt: '2026-01-01T00:00:00Z' }, deviceToken: this.deviceTokens.get(id) });
        }
        const activate = target.pathname.match(/^\/v1\/devices\/([^/]+)\/activate$/);
        if (activate) {
            if (body.code !== this.activationCode) return problem(401, 'invalid_credentials');
            const stored = this.accounts.get(this.pendingEmail ?? '');
            stored?.activeDevices.add(activate[1] as string);

            return json(200, this.stepOrSession(this.pendingEmail ?? ''));
        }
        if (target.pathname === '/v1/auth/mfa') {
            if (bearer !== 'pending-mfa' || body.code !== this.mfaCode) return problem(401, 'invalid_credentials');

            return json(200, this.session(this.pendingEmail ?? ''));
        }
        if (target.pathname === '/v1/auth/refresh') {
            this.refreshes++;
            this.accessToken = `access-${this.refreshes}`.padEnd(40, '0');

            return body.refreshToken === 'refresh'.padEnd(40, '0') ? json(200, this.sessionTokens()) : problem(401, 'invalid_credentials');
        }
        if (target.pathname === '/v1/auth/recovery') {
            const stored = this.accounts.get(body.email);

            return stored && stored.body.recoveryAuthKey === body.recoveryAuthKey
                ? json(200, { accountId: stored.body.accountId, recoveryProtectedVaultKey: stored.body.recoveryProtectedVaultKey })
                : problem(401, 'invalid_credentials');
        }
        if (target.pathname === '/v1/auth/recovery/reset') {
            const stored = this.accounts.get(body.email);
            if (!stored || stored.body.recoveryAuthKey !== body.recoveryAuthKey) return problem(401, 'invalid_credentials');
            Object.assign(stored.body, { kdf: body.kdf, authKey: body.authKey, protectedVaultKey: body.protectedVaultKey });

            return new Response(null, { status: 204 });
        }
        if (target.pathname === '/v1/account') return bearer === this.accessToken ? json(200, { ok: true }) : problem(401, 'unauthorized');

        return problem(404, 'not_found');
    };

    pendingEmail: string | null = null;

    enableMfa(email: string): void {
        const stored = this.accounts.get(email);
        if (stored) stored.mfa = true;
    }

    private login(body: Record<string, any>): Response {
        const stored = this.accounts.get(body.email);
        if (!stored || body.authKey !== stored.body.authKey) return problem(401, 'invalid_credentials');
        this.pendingEmail = body.email;
        for (const [id, token] of this.deviceTokens) {
            if (token === body.deviceToken && stored.activeDevices.has(id)) return json(200, this.stepOrSession(body.email));
        }

        return json(200, { status: 'device_required', pendingToken: 'pending-device', pendingTokenExpiresAt: '2026-01-01T00:10:00Z' });
    }

    private stepOrSession(email: string) {
        return this.accounts.get(email)?.mfa
            ? { status: 'mfa_required', pendingToken: 'pending-mfa', pendingTokenExpiresAt: '2026-01-01T00:10:00Z' }
            : this.session(email);
    }

    private sessionTokens() {
        return { accessToken: this.accessToken, accessTokenExpiresAt: '2026-01-01T00:15:00Z', refreshToken: 'refresh'.padEnd(40, '0'), refreshTokenExpiresAt: '2026-02-01T00:00:00Z' };
    }

    private session(email: string) {
        const b = this.accounts.get(email)?.body as Record<string, any>;

        return {
            status: 'authenticated',
            session: this.sessionTokens(),
            account: { id: b.accountId, name: b.name, email, role: 'admin', status: 'active', mfaEnabled: false, publicKey: b.publicKey, createdAt: '2026-01-01T00:00:00Z' },
            keys: { accountId: b.accountId, kdf: b.kdf, protectedVaultKey: b.protectedVaultKey, publicKey: b.publicKey, encryptedPrivateKey: b.encryptedPrivateKey },
        };
    }
}

