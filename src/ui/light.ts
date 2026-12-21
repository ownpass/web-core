import { LitElement } from 'lit';

/** A Lit element that renders into the page itself, so the shared stylesheet applies. */
export class LightElement extends LitElement {
    createRenderRoot(): this {
        return this;
    }
}
