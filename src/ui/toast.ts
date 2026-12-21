import '@ownpass/design-system';
import type { OpToast } from '@ownpass/design-system';

/** A short message at the bottom of the page. */
export function toast(text: string): void {
    let el = document.querySelector<OpToast>('op-toast');
    if (!el) {
        el = document.createElement('op-toast');
        document.body.append(el);
    }
    el.show(text);
}
