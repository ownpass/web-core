import { html, LitElement, nothing, type TemplateResult } from 'lit';
import { ApiError } from '../api/client';
import type { ServerInfo } from '../api/types';
import { LoginFlow, type LoginSteps, type Step, type Unlocked } from '../auth/login';
import { proveRecoveryKey, resetPassword, type RecoveryProof } from '../auth/recovery';
import { lookupInvitation, register, serverInfo } from '../auth/register';
import '@ownpass/design-system';
import { brandAside } from './brand';
import { api, devices } from './context';
import { copyText } from './clipboard';
import { toast } from './toast';

const STEP_LABELS = ['Log in', 'Name device', 'Confirm'];

type View = 'login' | 'device' | 'code' | 'mfa' | 'register' | 'recovery-key' | 'recover' | 'recover-reset';

const MIN_PASSWORD = 10;

const backArrow = html`<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.5 4 6.5 10l6 6"/></svg>`;
const backToLogin = html`<a class="back-link" href="#/login">${backArrow}Back to log in</a>`;

/** The screens before login: log in, name and confirm a device, second factor, register and recover. */
export class OpAuth extends LitElement {
    static properties = {
        view: { state: true }, busy: { state: true }, error: { state: true }, server: { state: true },
        invitation: { state: true }, recoveryKey: { state: true }, steps: { state: true },
    };

    declare view: View;
    declare busy: boolean;
    declare error: string;
    declare server: ServerInfo | null;
    declare invitation: { name: string; email: string } | null;
    declare recoveryKey: string;
    declare steps: boolean;
    /** Without the green panel, for the extension popup. */
    compact = false;

    onSignedIn: (unlocked: Unlocked) => void = () => {};
    /** Where the login happens. The browser extension runs it in its service worker. */
    newFlow: () => LoginSteps = () => new LoginFlow(api, devices);
    loadServer: () => Promise<ServerInfo> = () => serverInfo(api);
    /** Without registration and recovery, which the browser extension leaves to the web app. */
    loginOnly = false;
    /** A login that was interrupted, to continue at its step. */
    resume: Step | null = null;
    /** How to name this client when an administrator has switched it off. */
    clientName = 'The control panel';

    private flow!: LoginSteps;
    private deviceId = '';
    private knownDeviceId: string | null = null;
    private invitationToken = '';
    private email = '';
    private password = '';
    private proof: RecoveryProof | null = null;

    constructor() {
        super();
        this.view = 'login';
        this.busy = false;
        this.error = '';
        this.server = null;
        this.invitation = null;
        this.recoveryKey = '';
        this.steps = true;
    }

    createRenderRoot(): this {
        return this;
    }

    connectedCallback(): void {
        super.connectedCallback();
        this.flow ??= this.newFlow();
        if (this.resume) this.follow(this.resume);
        void this.open();
        window.addEventListener('hashchange', this.onHash);
    }

    disconnectedCallback(): void {
        window.removeEventListener('hashchange', this.onHash);
        super.disconnectedCallback();
    }

    private onHash = (): void => { void this.open(); };

    /** Reads the route: #/login, #/register (with an invitation token) or #/recover. */
    private async open(): Promise<void> {
        const [path, query = ''] = location.hash.replace(/^#\//, '').split('?');
        this.error = '';
        try {
            this.server ??= await this.loadServer();
        } catch {
            this.error = 'This server did not answer. Check that it is running.';
        }
        if (this.loginOnly) {
            if (!['device', 'code', 'mfa'].includes(this.view)) this.view = 'login';
        } else if (path === 'register') {
            this.invitationToken = new URLSearchParams(query).get('invitation') ?? '';
            this.invitation = null;
            if (this.invitationToken) {
                try {
                    this.invitation = await lookupInvitation(api, this.invitationToken);
                } catch {
                    this.error = 'This invitation is not valid any more. Ask an administrator for a new one.';
                }
            }
            this.view = 'register';
        } else if (path === 'recover') {
            this.view = 'recover';
        } else if (!['device', 'code', 'mfa', 'recovery-key'].includes(this.view)) {
            // A login in progress keeps its screen, so a route change cannot throw the person back to the start.
            this.view = this.server?.setupRequired && (path === '' || path === 'login') ? 'register' : 'login';
        }
    }

    private async run(work: () => Promise<void>): Promise<void> {
        this.busy = true;
        this.error = '';
        try {
            await work();
        } catch (e) {
            this.error = e instanceof ApiError ? this.describe(e) : e instanceof Error ? e.message : 'Something went wrong.';
        } finally {
            this.busy = false;
        }
    }

    private describe(e: ApiError): string {
        if (e.code === 'rate_limited') return 'Too many attempts. Wait a moment and try again.';
        if (e.code === 'account_inactive') return 'This account has been deactivated. Ask an administrator.';
        if (e.code === 'client_disabled') return `${this.clientName} is switched off on this server.`;
        if (e.status === 401) return 'That did not work. Check what you typed and try again.';

        return e.message;
    }

    private values(event: Event): Record<string, string> {
        event.preventDefault();
        const form = event.target as HTMLFormElement;

        return Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, String(v)]));
    }

    private follow(step: Step): void {
        if (step.kind === 'device') {
            this.knownDeviceId = step.knownDeviceId;
            this.view = 'device';
        } else if (step.kind === 'code') {
            this.deviceId = step.deviceId;
            this.view = 'code';
        } else if (step.kind === 'mfa') {
            this.view = 'mfa';
        } else {
            this.password = '';
            this.onSignedIn(step.unlocked);
        }
    }

    private logIn(email: string, password: string): Promise<void> {
        return this.run(async () => {
            this.email = email;
            this.password = password;
            this.flow = this.newFlow();
            this.follow(await this.flow.begin(email, password));
        });
    }

    private frame(title: string, intro: string | TemplateResult, fields: TemplateResult, button: string, links: TemplateResult, submit: (v: Record<string, string>) => void, stepIndex?: number): TemplateResult {
        return html`<op-auth-layout ?compact=${this.compact} heading=${brandAside.heading} text=${brandAside.text} logo=${brandAside.logo} logoAlt=${brandAside.logoAlt}>
            <form @submit=${(e: Event) => submit(this.values(e))}>
                ${stepIndex === undefined ? nothing : html`<op-steps .steps=${STEP_LABELS} .current=${stepIndex}></op-steps>`}
                <h1>${title}</h1><p class="muted">${intro}</p>
                ${fields}
                ${this.error ? html`<op-notice variant="error">${this.error}</op-notice>` : nothing}
                <op-button type="submit" block ?disabled=${this.busy}>${this.busy ? 'Working...' : button}</op-button>
                <p class="links">${links}</p>
            </form></op-auth-layout>`;
    }

    private field(name: string, label: string, options: { type?: string; value?: string; autocomplete?: string; readonly?: boolean; required?: boolean } = {}): TemplateResult {
        // op-input has no read-only state, so a locked value is a disabled field plus a hidden one that still submits.
        if (options.readonly) {
            return html`<op-input label=${label} type=${options.type ?? 'text'} .value=${options.value ?? ''} disabled></op-input><input type="hidden" name=${name} .value=${options.value ?? ''}>`;
        }

        return html`<op-input name=${name} label=${label} type=${options.type ?? 'text'} .value=${options.value ?? ''} autocomplete=${options.autocomplete ?? 'off'} ?required=${options.required ?? true} ?optional=${options.required === false}></op-input>`;
    }

    protected render(): TemplateResult {
        switch (this.view) {
            case 'device': return this.frame('Name this device', 'It is new to your server. We will e-mail you a code to confirm it.',
                this.field('name', 'Device name', { value: 'This browser' }), 'E-mail me a code',
                this.knownDeviceId ? html`<a href="#" @click=${(e: Event) => { e.preventDefault(); this.deviceId = this.knownDeviceId ?? ''; this.error = ''; this.view = 'code'; }}>I already have a code</a>` : html``,
                (v) => void this.run(async () => this.follow(await this.flow.registerDevice(v.name ?? ''))), 1);
            case 'code': return this.frame('Confirm this device', 'Enter the code from the e-mail.',
                this.field('code', 'Activation code', { autocomplete: 'one-time-code' }), 'Confirm device',
                html`<a href="#" @click=${(e: Event) => { e.preventDefault(); void this.run(async () => { await this.flow.resendCode(this.deviceId); toast('A new code is on its way'); }); }}>Send a new code</a>`,
                (v) => void this.run(async () => this.follow(await this.flow.activate(this.deviceId, v.code ?? ''))), 2);
            case 'mfa': return this.frame('Two-factor code', 'Enter the code from your authenticator app, or a backup code.',
                this.field('code', 'Verification code', { autocomplete: 'one-time-code' }), 'Verify', html`<a class="back-link" href="#/login" @click=${() => { this.view = 'login'; }}>${backArrow}Back to log in</a>`,
                (v) => void this.run(async () => this.follow(await this.flow.verifyMfa(v.code ?? ''))));
            case 'register': return this.renderRegister();
            case 'recovery-key': return this.renderRecoveryKey();
            case 'recover': return this.frame('Recover your account', 'Use the recovery key you saved when you made your account. It never leaves this device.',
                html`${this.field('email', 'E-mail address', { type: 'email', autocomplete: 'email' })}${this.field('key', 'Recovery key', { autocomplete: 'off' })}`,
                'Check the key', backToLogin,
                (v) => void this.run(async () => { this.proof = await proveRecoveryKey(api, v.email ?? '', v.key ?? ''); this.view = 'recover-reset'; }));
            case 'recover-reset': return this.frame('Choose a new master password', 'Your items stay as they are. Only the password around them changes, and every device is logged out.',
                html`${this.field('password', 'New master password', { type: 'password', autocomplete: 'new-password' })}${this.field('repeat', 'Repeat it', { type: 'password', autocomplete: 'new-password' })}${this.field('mfa', 'Two-factor code (if you use one)', { required: false, autocomplete: 'one-time-code' })}`,
                'Set password', backToLogin,
                (v) => void this.run(async () => {
                    const problem = this.passwordProblem(v.password ?? '', v.repeat ?? '');
                    if (problem || !this.proof) throw new Error(problem ?? 'Start again.');
                    await resetPassword(api, this.proof, v.password ?? '', v.mfa);
                    this.proof = null;
                    this.view = 'login';
                    location.hash = '#/login';
                    toast('Password set. Log in with it now.');
                }));
            default: return this.frame('Log in', this.server ? `To your server, ${this.server.name}.` : 'To your server.',
                html`${this.field('email', 'E-mail address', { type: 'email', autocomplete: 'username', value: this.email })}${this.field('password', 'Master password', { type: 'password', autocomplete: 'current-password' })}`,
                'Log in', this.loginOnly ? html`` : html`<a href="#/recover">Recover your account</a>${this.server?.setupRequired ? html`<a href="#/register">Set up this server</a>` : nothing}`,
                (v) => void this.logIn(v.email ?? '', v.password ?? ''));
        }
    }

    private passwordProblem(password: string, repeat: string): string | null {
        if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters. A few random words make a good one.`;
        if (password !== repeat) return 'The two passwords differ. Type them again.';

        return null;
    }

    private renderRegister(): TemplateResult {
        const setup = this.server?.setupRequired === true;
        const invited = this.invitation !== null;
        if (!setup && !invited) {
            return this.frame('Registration is by invitation', 'Ask an administrator of this server to invite you. They send a link to your e-mail address.', html``, 'Back to log in', html``, () => { location.hash = '#/login'; });
        }

        return this.frame(setup ? 'Set up your server' : 'Create your account',
            setup ? 'You are the first person here, so you will be the administrator.' : `You were invited as ${this.invitation?.email}.`,
            html`${this.field('name', 'Your name', { value: this.invitation?.name ?? '', autocomplete: 'name' })}
                ${this.field('email', 'E-mail address', { type: 'email', value: this.invitation?.email ?? '', readonly: invited, autocomplete: 'email' })}
                ${this.field('password', 'Master password', { type: 'password', autocomplete: 'new-password' })}
                ${this.field('repeat', 'Repeat it', { type: 'password', autocomplete: 'new-password' })}
                <p class="muted">The master password cannot be reset by the server. Only the recovery key you get next can do that.</p>`,
            'Create account', html`<a href="#/login">I have an account</a>`,
            (v) => void this.run(async () => {
                const problem = this.passwordProblem(v.password ?? '', v.repeat ?? '');
                if (problem) throw new Error(problem);
                this.recoveryKey = await register(api, v.email ?? '', v.name ?? '', v.password ?? '', this.invitationToken || undefined);
                // The server has an account now, so the cached "setup required" is stale. A route change would show setup again.
                if (this.server) this.server = { ...this.server, setupRequired: false };
                this.email = (v.email ?? '').trim().toLowerCase();
                this.password = v.password ?? '';
                this.view = 'recovery-key';
            }));
    }

    private renderRecoveryKey(): TemplateResult {
        return this.frame('Keep your recovery key', html`If you forget your master password, this key is the only way back in. It is shown once. Print it or store it somewhere safe, away from this device.`,
            html`<op-copyable .value=${this.recoveryKey} label="Copy the recovery key" mono large data-testid="recovery-key" @op-copy=${() => void copyText(this.recoveryKey, 'Recovery key')}>${this.recoveryKey}</op-copyable>
                <op-checkbox name="saved" required>I have stored my recovery key</op-checkbox>`,
            'Continue to log in', html``,
            () => {
                const email = this.email;
                const password = this.password;
                this.recoveryKey = '';
                this.view = 'login';
                location.hash = '#/login';
                void this.logIn(email, password);
            });
    }
}

customElements.define('op-auth', OpAuth);
