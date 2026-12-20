import qrcode from 'qrcode-generator';

/** What a card number is drawn as: bars (their widths in modules, bar then space) or a square of modules. */
export type Drawing = { kind: 'bars'; widths: string } | { kind: 'qr'; modules: boolean[][] };

export const BARCODE_FORMATS = ['Automatic', 'Code 128', 'EAN-13 or UPC-A', 'QR code'];

/** Code 128: the widths of bar, space, bar, space... for each value. The last one is the stop mark. */
const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 '
    + '123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 '
    + '232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 '
    + '313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 '
    + '111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 '
    + '111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 '
    + '114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112').split(' ');

const EAN = '3211 2221 2122 1411 1132 1231 1114 1312 1213 3112'.split(' ');
/** Which of the left six digits are mirrored tells the scanner the first digit. */
const PARITY = 'LLLLLL LLGLGG LLGGLG LLGGGL LGLLGG LGGLLG LGGGLL LGLGLG LGLGGL LGGLGL'.split(' ');

export function isEan13(digits: string): boolean {
    if (!/^\d{13}$/.test(digits)) return false;
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(digits[i]) * (i % 2 ? 3 : 1);

    return (10 - (sum % 10)) % 10 === Number(digits[12]);
}

function ean13(digits: string): string {
    let widths = '111';
    for (let i = 1; i <= 6; i++) {
        const pattern = EAN[Number(digits[i])] ?? '';
        widths += PARITY[Number(digits[0])]?.[i - 1] === 'G' ? [...pattern].reverse().join('') : pattern;
    }
    widths += '11111';
    for (let j = 7; j <= 12; j++) widths += EAN[Number(digits[j])] ?? '';

    return `${widths}111`;
}

/** Set C packs two digits in one symbol, which keeps long numbers narrow. Set B covers other text. */
function code128(text: string): string {
    const pairs = /^(\d\d)+$/.test(text);
    const codes = [pairs ? 105 : 104];
    if (pairs) for (let i = 0; i < text.length; i += 2) codes.push(Number(text.slice(i, i + 2)));
    else for (const c of text) codes.push(c.charCodeAt(0) - 32);
    const check = codes.reduce((sum, code, position) => sum + code * (position || 1), 0) % 103;

    return [...codes, check, 106].map((code) => C128[code] ?? '').join('');
}

export function qrModules(text: string): boolean[][] {
    const qr = qrcode(0, 'M');
    qr.addData(text, 'Byte');
    qr.make();
    const size = qr.getModuleCount();

    return Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => qr.isDark(y, x)));
}

/** Null when the number cannot be drawn in the chosen format. Automatic picks EAN-13 for a valid number, else Code 128. */
export function drawing(number: string, format: string): Drawing | null {
    const text = number.replace(/[\s-]/g, '');
    if (!/^[ -~]{1,40}$/.test(text)) return null;
    if (format === 'QR code') return { kind: 'qr', modules: qrModules(text) };
    const digits = /^\d{12}$/.test(text) ? `0${text}` : text;
    if (format === 'EAN-13 or UPC-A' && !isEan13(digits)) return null;

    return { kind: 'bars', widths: format !== 'Code 128' && isEan13(digits) ? ean13(digits) : code128(text) };
}
