/** Reads CSV as RFC 4180 writes it: quoted values may hold commas, quotes and line breaks. */
export function parseCsv(input: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let value = '';
    let quoted = false;
    const source = input.replace(/^\uFEFF/, '');

    for (let i = 0; i < source.length; i++) {
        const c = source[i] as string;
        if (quoted) {
            if (c !== '"') value += c;
            else if (source[i + 1] === '"') { value += '"'; i++; }
            else quoted = false;
        } else if (c === '"' && value === '') {
            quoted = true;
        } else if (c === ',') {
            row.push(value);
            value = '';
        } else if (c === '\n' || c === '\r') {
            if (c === '\r' && source[i + 1] === '\n') i++;
            rows.push([...row, value]);
            row = [];
            value = '';
        } else {
            value += c;
        }
    }
    if (quoted) throw new Error('The file ends in the middle of a value. It may be damaged or cut off.');
    if (value !== '' || row.length) rows.push([...row, value]);

    return rows.filter((r) => r.length > 1 || r[0] !== '');
}

/** The rows after the header, each as a lookup by column name. */
export function csvRecords(rows: string[][]): Record<string, string>[] {
    const [header = [], ...rest] = rows;

    return rest.map((row) => Object.fromEntries(header.map((column, i) => [column.trim(), row[i] ?? ''])));
}
