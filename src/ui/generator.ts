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
        password: { state: true }, bits: { state: true },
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
        return html`<op-range label=${label} unit=${unit} min=${min} max=${max} .value=${String(value)}
            @op-input=${(e: CustomEvent<{ value: number }>) => { set(e.detail.value); this.make(); }}></op-range>`;
    }

    private characterSettings(): TemplateResult {
        const kind = (label: string, sample: string, value: boolean, set: (v: boolean) => void) => html`<op-choice-tile ?checked=${value}
            @op-change=${(e: CustomEvent<{ checked: boolean }>) => { set(e.detail.checked); this.make(); }}><span slot="sample">${sample}</span>${label}</op-choice-tile>`;

        return html`${this.slider('Length', 'characters', this.length, 8, 64, (v) => { this.length = v; })}
            <op-field-group legend="Characters" columns>
                ${kind('Lowercase', 'abc', this.lower, (v) => { this.lower = v; })}
                ${kind('Uppercase', 'ABC', this.upper, (v) => { this.upper = v; })}
                ${kind('Digits', '123', this.digits, (v) => { this.digits = v; })}
                ${kind('Symbols', '#$&', this.symbols, (v) => { this.symbols = v; })}
            </op-field-group>`;
    }

    private wordSettings(): TemplateResult {
        const box = (label: string, value: boolean, set: (v: boolean) => void) => html`<op-checkbox ?checked=${value}
            @op-change=${(e: CustomEvent<{ checked: boolean }>) => { set(e.detail.checked); this.make(); }}>${label}</op-checkbox>`;

        return html`${this.slider('Length', 'words', this.words, 4, 10, (v) => { this.words = v; })}
            <op-select label="Between words" .value=${this.separator} .options=${SEPARATORS.map(([value, label]) => ({ value, label }))}
                @op-change=${(e: CustomEvent<{ value: string }>) => { this.separator = e.detail.value; this.make(); }}></op-select>
            ${box('Start each word with a capital', this.capitalize, (v) => { this.capitalize = v; })}
            ${box('Add a digit', this.number, (v) => { this.number = v; })}`;
    }

    protected render(): TemplateResult {
        const rating = !this.password ? '' : this.mode === 'characters' ? strength(this.password) : rate(this.bits);

        return html`<div class="page">${pageHead('Generator')}
            <form class="gen" @submit=${(e: Event) => { e.preventDefault(); this.make(); }}>
                <op-segmented label="Kind of password" .value=${this.mode} .options=${MODES.map(([value, label]) => ({ value, label }))}
                    @op-change=${(e: CustomEvent<{ value: string }>) => { this.mode = e.detail.value as Mode; this.make(); }}></op-segmented>
                <op-password large .value=${this.password} empty="Select at least one kind of character."></op-password>
                <div class="foot">
                    <op-strength-meter level=${rating.toLowerCase()}>${rating}</op-strength-meter>
                    <div class="actions"><op-button variant="quiet" type="submit" ?disabled=${!this.password}>Generate another</op-button>
                        <op-button ?disabled=${!this.password} @click=${() => void copyText(this.password, 'Password')}>Copy password</op-button></div>
                </div>
                ${this.mode === 'characters' ? this.characterSettings()
                    : this.mode === 'words' ? this.wordSettings()
                    : this.slider('Length', this.sentences === 1 ? 'sentence' : 'sentences', this.sentences, 1, 3, (v) => { this.sentences = v; })}
            </form></div>`;
    }
}

customElements.define('op-generator', OpGenerator);
