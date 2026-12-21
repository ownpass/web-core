import { toast } from './toast';

const CLEAR_AFTER_MS = 30_000;
let timer: number | undefined;

let scheduleClear = (): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => { void navigator.clipboard.writeText('').catch(() => undefined); }, CLEAR_AFTER_MS);
};

/** For a page that may be gone within 30 seconds, like an extension popup: someone else clears the clipboard. */
export function setClipboardClearer(schedule: () => void): void {
    scheduleClear = schedule;
}

/** Copies a value and clears the clipboard 30 seconds later (crypto-spec 8). */
export async function copyText(text: string, what: string): Promise<void> {
    if (!navigator.clipboard) {
        toast('This browser does not allow copying here');

        return;
    }
    try {
        await navigator.clipboard.writeText(text);
    } catch {
        toast('Could not copy. Show it and copy by hand.');

        return;
    }
    toast(`${what} copied`);
    scheduleClear();
}
