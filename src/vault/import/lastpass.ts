import { csvRecords } from './csv.ts';
import { authenticator, item, type ImportFile, type ImportItem } from './types.ts';

interface Template {
    type: string;
    /** The LastPass name of a value, and the OwnPass field it goes into. Other lines go under the note. */
    fields: Record<string, string>;
    fixed?: Record<string, string>;
}

// The secure note kinds whose field names are known. Any other kind stays a secure note with all its text.
const TEMPLATES: Record<string, Template> = {
    'Credit Card': { type: 'card', fields: { 'Number': 'number', 'Name on Card': 'holder', 'Security Code': 'cvc', 'Expiration Date': 'expiry' } },
    'Bank Account': { type: 'bank', fields: { 'Bank Name': 'bank', 'IBAN Number': 'iban', 'SWIFT Code': 'bic' } },
    'Passport': { type: 'identity', fields: { 'Number': 'number', 'Name': 'holder', 'Country': 'country', 'Issued Date': 'issued', 'Expiration Date': 'expires' }, fixed: { kind: 'Passport' } },
    'Driver\'s License': { type: 'identity', fields: { 'Number': 'number', 'Name': 'holder', 'Country': 'country', 'Expiration Date': 'expires' }, fixed: { kind: 'Driving licence' } },
};

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** "June,20,2020" as a date field wants it, "June,2020" as a card shows it. Anything else is left as written. */
function date(value: string, field: string): string {
    const parts = value.split(',').map((p) => p.trim()).filter((p) => p !== '');
    const month = MONTHS.indexOf((parts[0] ?? '').toLowerCase()) + 1;
    const mm = String(month).padStart(2, '0');
    if (!month) return value;
    if (field === 'expiry' && parts.length === 2) return `${mm}/${parts[1]}`;

    return parts.length === 3 ? `${parts[2]}-${mm}-${(parts[1] as string).padStart(2, '0')}` : value;
}

function secureNote(name: string, body: string, notes: string[]): ImportItem {
    const lines = body.split(/\r?\n/);
    const template = lines[0]?.startsWith('NoteType:') ? TEMPLATES[lines[0].slice('NoteType:'.length).trim()] : undefined;
    if (!template) return item('note', name, { text: body }, notes);

    const fields: Record<string, string> = { ...template.fixed };
    const rest: string[] = [];
    for (let i = 1; i < lines.length; i++) {
        const line = lines[i] as string;
        const colon = line.indexOf(':');
        const key = colon < 0 ? '' : line.slice(0, colon);
        const value = line.slice(colon + 1).trim();
        // "Notes" comes last and runs to the end, over as many lines as it needs.
        if (key === 'Notes') {
            rest.push([value, ...lines.slice(i + 1)].join('\n').trim());
            break;
        }
        const field = Object.hasOwn(template.fields, key) ? template.fields[key] as string : undefined;
        if (field !== undefined) {
            fields[field] = ['expiry', 'issued', 'expires'].includes(field) ? date(value, field) : value;
        } else if (colon < 0) {
            if (line.trim() !== '') rest.push(line);
        } else if (value.replace(/,/g, '') !== '' && key !== 'Language') {
            rest.push(line);
        }
    }

    return item(template.type, name, fields, [...rest, ...notes]);
}

export function readLastpass(rows: string[][]): ImportFile {
    const items = csvRecords(rows).flatMap((row) => {
        const name = row.name || 'Untitled';
        // LastPass writes a folder inside a folder as "Outer\Inner".
        const path = row.grouping && row.grouping !== '(none)' ? row.grouping.split('\\').filter(Boolean) : [];
        const filed = (made: ImportItem): ImportItem => (path.length ? { ...made, folder: path } : made);
        if (row.url === 'http://sn') {
            return filed(secureNote(name, row.extra ?? '', []));
        }

        const login = item('login', name, {
            username: row.username ?? '',
            password: row.password ?? '',
            // LastPass writes "http://" for a login without an address.
            url: row.url === 'http://' ? '' : row.url ?? '',
            note: row.extra ?? '',
        });

        return [login, ...authenticator(name, row.totp ?? '', row.username ?? '')].map(filed);
    });

    return { source: 'LastPass', items, warnings: ['A LastPass file holds no attachments and no password history.'] };
}
