/** A problem+json answer of the server (openapi.yaml of ownpass/spec, Problem). */
export class ApiError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
        readonly errors: { field: string; message: string }[] = [],
        readonly body: unknown = null,
    ) {
        super(message);
    }
}

export interface Session {
    accessToken: string;
    accessTokenExpiresAt: string;
    refreshToken: string;
    refreshTokenExpiresAt: string;
}

type Credential = 'none' | 'access' | 'pending';

export interface RequestOptions {
    body?: unknown;
    /** Which token to send. The default is the access token of the session. */
    credential?: Credential;
    headers?: Record<string, string>;
    query?: Record<string, string>;
}

export interface ApiResponse<T> {
    status: number;
    body: T;
    headers: Headers;
}

/**
 * The HTTP client of the API. Tokens live in memory only: a reload logs out, because the vault key is gone then too.
 * An access token that the server refuses is refreshed once, and concurrent calls share that refresh.
 */
export class ApiClient {
    private session: Session | null = null;
    private pending: string | null = null;
    private refreshing: Promise<boolean> | null = null;

    /** Called when the session cannot be refreshed any more. */
    onSessionLost: () => void = () => {};
    /** Called with the new tokens after a refresh. The refresh token changes each time, so a stored copy must follow. */
    onSessionRefreshed: (session: Session) => void = () => {};

    constructor(private readonly fetcher: typeof fetch = (...args) => globalThis.fetch(...args), private readonly base = '') {}

    setSession(session: Session | null): void {
        this.session = session;
        this.pending = null;
    }

    /** The tokens in use, for a client that has to keep them somewhere while it is not running. */
    get tokens(): Session | null {
        return this.session;
    }

    setPending(token: string | null): void {
        this.pending = token;
    }

    get signedIn(): boolean {
        return this.session !== null;
    }

    async get<T>(path: string, options: RequestOptions = {}): Promise<T> {
        return (await this.send<T>('GET', path, options)).body;
    }

    async post<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
        return (await this.send<T>('POST', path, { ...options, body })).body;
    }

    async send<T>(method: string, path: string, options: RequestOptions = {}): Promise<ApiResponse<T>> {
        const credential = options.credential ?? 'access';
        const response = await this.once(method, path, options);
        if (response.status === 401 && credential === 'access' && this.session !== null && await this.refresh()) {
            return this.parse<T>(await this.once(method, path, options));
        }

        return this.parse<T>(response);
    }

    /** Exchanges the refresh token. Resolves false when that fails, and then the session is gone. */
    refresh(): Promise<boolean> {
        this.refreshing ??= this.doRefresh().finally(() => { this.refreshing = null; });

        return this.refreshing;
    }

    private async doRefresh(): Promise<boolean> {
        const token = this.session?.refreshToken;
        if (!token) return false;

        const response = await this.once('POST', '/v1/auth/refresh', { body: { refreshToken: token }, credential: 'none' });
        if (!response.ok) {
            this.session = null;
            this.onSessionLost();

            return false;
        }
        this.session = await response.json() as Session;
        this.onSessionRefreshed(this.session);

        return true;
    }

    private once(method: string, path: string, options: RequestOptions): Promise<Response> {
        const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
        const token = options.credential === 'none' ? null : options.credential === 'pending' ? this.pending : this.session?.accessToken ?? null;
        if (token) headers.Authorization = `Bearer ${token}`;
        if (options.body !== undefined) headers['Content-Type'] = 'application/json';
        const query = options.query ? `?${new URLSearchParams(options.query)}` : '';

        return this.fetcher(`${this.base}${path}${query}`, {
            method,
            headers,
            body: options.body === undefined ? undefined : JSON.stringify(options.body),
            cache: 'no-store',
        });
    }

    private async parse<T>(response: Response): Promise<ApiResponse<T>> {
        const text = response.status === 204 || response.status === 304 ? '' : await response.text();
        const body = text === '' ? null : JSON.parse(text) as unknown;
        if (response.ok || response.status === 304) return { status: response.status, body: body as T, headers: response.headers };

        const problem = (body ?? {}) as { code?: string; title?: string; detail?: string; errors?: { field: string; message: string }[] };

        throw new ApiError(response.status, problem.code ?? 'error', problem.detail ?? problem.title ?? `The server answered ${response.status}.`, problem.errors ?? [], body);
    }
}
