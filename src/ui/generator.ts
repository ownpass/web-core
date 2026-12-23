import { html, type TemplateResult } from 'lit';
import { generatePassword, rate, strength } from '../vault/display';
import { sentencePassphrase, wordPassphrase } from '../vault/passphrase';
import { copyText } from './clipboard';
import { pageHead } from './common';
import '@ownpass/design-system';
import { LightElement } from './light';

type Mode = 'characters' | 'words' | 'sentence';

const MODES: [Mode, string][] = [['characters', 'Characters'], ['words', 'Words'], ['sentence', 'Sentence']];
const SEPARATORS: [string, string][] = [['-', 'Hyphen'], [' ', 'Space'], ['.', 'Period'], ['_', 'Underscore']];

/** A password generator that does not need an item. */
export class OpGenerator extends LightElement {
    static properties = {
        mode: { state: true }, length: { state: true }, lower: { state: true }, upper: { state: true }, digits: { state: true }, symbols: { state: true },
        words: { state: true }, separator: { state: true }, capitalize: { state: true }, number: { state: true }, sentences: { state: true },
        password: { state: true }, bits: { state: true }, compact: { type: Boolean },
    };

    declare mode: Mode;
    declare length: number;
    declare lower: boolean;
    declare upper: boolean;
    declare digits: boolean;
    declare symbols: boolean;
    declare words: number;
    declare separator: string;
    declare capitalize: boolean;
    declare number: boolean;
    declare sentences: number;
    declare password: string;
    /** Only for words and sentences. Random characters are rated from the password itself. */
    declare bits: number;
    /** For a narrow and low space, such as the popup of a browser extension. */
    declare compact: boolean;

    constructor() {
        super();
        this.mode = 'characters';
        this.length = 20;
        this.lower = this.upper = this.digits = this.symbols = true;
        this.words = 6;
        this.separator = '-';
        this.capitalize = this.number = false;
        this.sentences = 2;
        this.password = '';
        this.bits = 0;
        this.compact = false;
    }

    connectedCallback(): void {
        super.connectedCallback();
        this.make();
    }

    private make(): void {
        if (this.mode === 'characters') {
            this.password = generatePassword({ length: this.length, lowercase: this.lower, uppercase: this.upper, digits: this.digits, symbols: this.symbols });

            return;
        }
        const made = this.mode === 'words'
            ? wordPassphrase({ words: this.words, separator: this.separator, capitalize: this.capitalize, number: this.number })
            : sentencePassphrase(this.sentences);
        this.password = made.text;
        this.bits = made.bits;
    }

    private slider(label: string, unit: string, value: number, min: number, max: number, set: (v: number) => void): TemplateResult {
        const change = (v: number) => { set(v); this.make(); };

        // The number of the design system's slider is too large here, so this is one with the number in the text.
        return this.compact ? html`<label class="range"><span>${label}</span><span><strong>${value}</strong> ${unit}</span>
                <input type="range" aria-label=${label} min=${min} max=${max} .value=${String(value)} style="--fill: ${((value - min) / (max - min)) * 100}%"
                    @input=${(e: Event) => change(Number((e.target as HTMLInputElement).value))}></label>`
            : html`<op-range label=${label} unit=${unit} min=${min} max=${max} .value=${String(value)}
                @op-input=${(e: CustomEvent<{ value: number }>) => change(e.detail.value)}></op-range>`;
    }

    /** The tile of the design system is too tall for a low space, so this is a flat one. */
    private flatTile(label: string, sample: string, value: boolean, set: (v: boolean) => void): TemplateResult {
        return html`<label><span class="sample" aria-hidden="true">${sample}</span><span>${label}</span>
            <input type="checkbox" .checked=${value} @change=${(e: Event) => set((e.target as HTMLInputElement).checked)}></label>`;
    }

    private characterSettings(): TemplateResult {
        const kind = (label: string, sample: string, value: boolean, set: (v: boolean) => void) => {
            const change = (e: CustomEvent<{ checked: boolean }>) => { set(e.detail.checked); this.make(); };

            return this.compact ? this.flatTile(label, sample, value, (v) => { set(v); this.make(); })
                : html`<op-choice-tile ?checked=${value} @op-change=${change}><span slot="sample">${sample}</span>${label}</op-choice-tile>`;
        };
        const kinds = [
            kind('Lowercase', 'abc', this.lower, (v) => { this.lower = v; }),
            kind('Uppercase', 'ABC', this.upper, (v) => { this.upper = v; }),
            kind('Digits', '123', this.digits, (v) => { this.digits = v; }),
            kind('Symbols', '#$&', this.symbols, (v) => { this.symbols = v; }),
        ];

        return html`${this.slider('Length', 'characters', this.length, 8, 64, (v) => { this.length = v; })}
            ${this.compact ? html`<op-field-group legend="Characters"><div class="kinds">${kinds}</div></op-field-group>`
                : html`<op-field-group legend="Characters" columns>${kinds}</op-field-group>`}`;
    }

    private wordSettings(): TemplateResult {
        const box = (label: string, value: boolean, set: (v: boolean) => void) => html`<op-checkbox ?checked=${value}
            @op-change=${(e: CustomEvent<{ checked: boolean }>) => { set(e.detail.checked); this.make(); }}>${label}</op-checkbox>`;

        return html`${this.slider('Length', 'words', this.words, 4, 10, (v) => { this.words = v; })}
            <op-select label="Between words" .value=${this.separator} .options=${SEPARATORS.map(([value, label]) => ({ value, label }))}
                @op-change=${(e: CustomEvent<{ value: string }>) => { this.separator = e.detail.value; this.make(); }}></op-select>
            ${this.compact ? html`<div class="kinds">
                    ${this.flatTile('Capitals', 'Ab', this.capitalize, (v) => { this.capitalize = v; this.make(); })}
                    ${this.flatTile('Add a digit', '123', this.number, (v) => { this.number = v; this.make(); })}</div>`
                : html`${box('Start each word with a capital', this.capitalize, (v) => { this.capitalize = v; })}
                    ${box('Add a digit', this.number, (v) => { this.number = v; })}`}`;
    }

    private setMode(mode: Mode): void {
        this.mode = mode;
        this.make();
    }

    /** A narrow space has one button for each kind, as wide as the space together. */
    private modeSwitch(): TemplateResult {
        if (this.compact) {
            return html`<div class="modes" role="group" aria-label="Kind of password">${MODES.map(([value, label]) => html`<button type="button"
                aria-pressed=${value === this.mode ? 'true' : 'false'} @click=${() => this.setMode(value)}>${label}</button>`)}</div>`;
        }

        return html`<op-segmented label="Kind of password" .value=${this.mode} .options=${MODES.map(([value, label]) => ({ value, label }))}
            @op-change=${(e: CustomEvent<{ value: string }>) => this.setMode(e.detail.value as Mode)}></op-segmented>`;
    }

    private output(rating: string): TemplateResult {
        return html`<op-password large .value=${this.password} empty="Select at least one kind of character."></op-password>
            <div class="foot">
                <op-strength-meter level=${rating.toLowerCase()}>${rating}</op-strength-meter>
                <div class="actions"><op-button variant="quiet" type="submit" ?disabled=${!this.password}>Generate another</op-button>
                    <op-button ?disabled=${!this.password} @click=${() => void copyText(this.password, 'Password')}>Copy password</op-button></div>
            </div>`;
    }

    /** The password in a box of its own, so it stands out from the settings around it. The box keeps its height, so nothing below it moves. */
    private compactOutput(rating: string): TemplateResult {
        // An icon button does not submit the form, so it makes the password itself.
        return html`<div class="result">
                <div class=${this.password.length > 100 ? 'value long' : 'value'}><op-password .value=${this.password} empty="Select at least one kind of character."></op-password></div>
                <div class="foot">
                    <op-strength-meter level=${rating.toLowerCase()}>${rating}</op-strength-meter>
                    <op-icon-button small icon="refresh" label="Generate another" ?disabled=${!this.password} @click=${() => this.make()}></op-icon-button>
                </div>
            </div>
            <op-button block ?disabled=${!this.password} @click=${() => void copyText(this.password, 'Password')}>Copy password</op-button>`;
    }

    protected render(): TemplateResult {
        const rating = !this.password ? '' : this.mode === 'characters' ? strength(this.password) : rate(this.bits);

        return html`<div class="page">${pageHead('Generator')}
            <form class="gen" @submit=${(e: Event) => { e.preventDefault(); this.make(); }}>
                ${this.modeSwitch()}
                ${this.compact ? this.compactOutput(rating) : this.output(rating)}
                ${this.mode === 'characters' ? this.characterSettings()
                    : this.mode === 'words' ? this.wordSettings()
                    : this.slider('Length', this.sentences === 1 ? 'sentence' : 'sentences', this.sentences, 1, 3, (v) => { this.sentences = v; })}
            </form></div>`;
    }
}

customElements.define('op-generator', OpGenerator);
