import { html, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { until } from 'lit/directives/until.js';
import { typeIcon } from './typeIcons.ts';

/** The icon of a website once it is there, and the icon of the item type until then or without one. */
export const siteIcon = (type: string, icon: Promise<string | null>): unknown => until(
    icon.then((source): unknown => source ? keyed(source, image(source, type)) : typeIcon(type)),
    typeIcon(type),
);

/** A site can send bytes that only look like an image: then the icon of the type takes over. */
const image = (source: string, type: string): TemplateResult => html`<img src=${source} alt="" width="26" height="26" style="object-fit:contain"
    @error=${(e: Event) => { const img = e.target as HTMLImageElement; img.hidden = true; img.nextElementSibling?.removeAttribute('hidden'); }}><span hidden>${typeIcon(type)}</span>`;
