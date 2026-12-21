import { html, nothing, type TemplateResult } from 'lit';
import type { ItemField } from '../vault/itemTypes';
import { generatePassword } from '../vault/display';
import { parseTotp } from '../vault/totp';

export const OTP_HINT = 'This is not a setup key. Paste the key or otpauth:// address the service shows for authenticator apps.';

/** The input for one field of an item form. The elements take part in the form, so `FormData` reads them by name. */
export function itemInput(f: ItemField, value: string): TemplateResult {
    const optional = f.optional === true;
    const required = !optional;

    if (!f.secret) {
        if (f.type === 'textarea') return html`<op-textarea name=${f.name} label=${f.label} ?optional=${optional} ?required=${required} .value=${value}></op-textarea>`;
        if (f.choices) {
            const blank = optional && !f.barcodeFormat;
            const choices = value && !f.choices.includes(value) ? [...f.choices, value] : f.choices;

            return html`<op-select name=${f.name} label=${f.label} ?optional=${optional} ?blank=${blank} .options=${choices} .value=${value || (blank ? '' : choices[0] ?? '')}></op-select>`;
        }

        return html`<op-input name=${f.name} label=${f.label} type=${f.type ?? 'text'} ?optional=${optional} ?required=${required} .value=${value}></op-input>`;
    }

    const suggest = (e: Event) => {
        (e.currentTarget as HTMLElement & { value: string }).value = generatePassword({ length: 20, lowercase: true, uppercase: true, digits: true, symbols: true });
    };
    const check = (e: CustomEvent<{ value: string }>) => {
        const field = e.currentTarget as HTMLElement & { error: string };
        const text = e.detail.value;
        field.error = text && !parseTotp(text) ? OTP_HINT : '';
    };

    return html`<op-secret-input name=${f.name} label=${f.label} ?optional=${optional} ?required=${required} ?multiline=${f.type === 'textarea'}
        ?generate=${f.password === true && f.type !== 'textarea'} placeholder=${f.otp ? 'Setup key or otpauth:// address' : nothing} autocomplete="new-password"
        .value=${value} @op-generate=${suggest} @op-change=${f.otp ? check : nothing}></op-secret-input>`;
}
