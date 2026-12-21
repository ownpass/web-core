import { html, type TemplateResult } from 'lit';
import type { Account } from '../api/types';
import { unlockVault } from '../auth/unlock';
import type { Unlocked } from '../auth/login';
import { api } from './context';
import '@ownpass/design-system';
import { brandAside } from './brand';
import { errorText } from './common';
import { LightElement } from './light';

/** Shown after a lock: the server session is still there, but the keys are gone until the password is typed again. */
export class OpUnlock extends LightElement {
    static properties = { account: { attribute: false }, compact: { type: Boolean }, busy: { state: true }, error: { state: true } };

    declare account: Account;
    /** Without the green panel, for the extension popup. */
    declare compact: boolean;
    declare busy: boolean;
    declare error: string;
    onUnlocked: (unlocked: Unlocked) => void = () => {};
    onLogout: () => void = () => {};
    /** Where the password is checked. The browser extension does it in its service worker. */
    unlock: (account: Account, password: string) => Promise<Unlocked> = (account, password) => unlockVault(api, account, password);

    constructor() {
        super();
        this.compact = false;
        this.busy = false;
        this.error = '';
    }

    private async submit(event: Event): Promise<void> {
        event.preventDefault();
        const password = String(new FormData(event.target as HTMLFormElement).get('password') ?? '');
        this.busy = true;
        this.error = '';
        try {
            this.onUnlocked(await this.unlock(this.account, password));
        } catch (e) {
            this.error = errorText(e);
        } finally {
            this.busy = false;
        }
    }

    protected render(): TemplateResult {
        return html`<op-auth-layout ?compact=${this.compact} heading=${brandAside.heading} text=${brandAside.text} logo=${brandAside.logo} logoAlt=${brandAside.logoAlt}>
            <form @submit=${(e: Event) => void this.submit(e)}>
                <h1>Locked</h1><p class="muted">${this.account.name}, type your master password to open your vault again.</p>
                <input type="email" name="username" autocomplete="username" .value=${this.account.email} hidden>
                <op-input name="password" type="password" label="Master password" autocomplete="current-password" required autofocus .error=${this.error}></op-input>
                <op-button type="submit" block ?disabled=${this.busy}>${this.busy ? 'Working...' : 'Unlock'}</op-button>
                <p class="links"><a href="#" @click=${(e: Event) => { e.preventDefault(); this.onLogout(); }}>Log out instead</a></p>
            </form></op-auth-layout>`;
    }
}

customElements.define('op-unlock', OpUnlock);
