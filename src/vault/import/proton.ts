import { csvRecords } from './csv.ts';
import { authenticator, count, isObject, item, list, text, type ImportFile, type ImportItem } from './types.ts';

const TRASHED = 2;

/** The keys of a card, identity or other content, as words: "socialSecurityNumber" is "Social security number". */
const words = (key: string): string => {
    const spaced = key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/** The content keys that have no field of their own, as lines for the note. Empty and nested values are left out. */
const leftover = (content: Record<string, unknown>, used: string[]): string[] => Object.entries(content)
    .filter(([key]) => !used.includes(key))
    .map(([key, value]) => (typeof value === 'string' && value !== '' ? `${words(key)}: ${value}` : ''))
    .filter((line) => line !== '');

/** "2027-01" or "012027" as a card shows it. */
const expiry = (value: string): string => value.replace(/^(\d{4})-(\d{2})$/, '$2/$1').replace(/^(\d{2})(\d{4})$/, '$1/$2');

/** The extra fields and sections a person added themselves. */
function custom(fields: unknown): { lines: string[]; otp: string } {
    const lines: string[] = [];
    let otp = '';
    for (const field of list(fields)) {
        if (!isObject(field) || !isObject(field.data)) continue;
        const label = text(field.fieldName) || 'Field';
        const uri = text(field.data.totpUri);
        if (uri && !otp) otp = uri;
        else {
            const value = uri || text(field.data.content) || text(field.data.timestamp);
            if (value) lines.push(`${label}: ${value}`);
        }
    }

    return { lines, otp };
}

function convert(data: Record<string, unknown>, aliasEmail: string): ImportItem[] {
    const meta = isObject(data.metadata) ? data.metadata : {};
    const content = isObject(data.content) ? data.content : {};
    const name = text(meta.name) || 'Untitled';
    const note = text(meta.note);
    const sections = [...list(content.sections), ...list(content.extraSections)];
    const own = custom([...list(data.extraFields), ...sections.flatMap((s) => (isObject(s) ? list(s.sectionFields) : []))]);
    const extras = [...own.lines, ...['extraPersonalDetails', 'extraAddressDetails', 'extraContactDetails', 'extraWorkDetails'].flatMap((key) => custom(content[key]).lines)];
    const lines = (...more: string[]) => [...more, ...extras, ...(own.otp ? [`One-time code: ${own.otp}`] : [])];

    switch (data.type) {
        case 'login': {
            const username = text(content.itemUsername);
            const email = text(content.itemEmail);
            const [url = '', ...others] = list(content.urls).map(text).filter((u) => u !== '');
            const otp = text(content.totpUri);

            const login = item('login', name, {
                username: username || email,
                password: text(content.password),
                url,
                otherUrls: others.join('\n'),
                note,
            }, [...(username && email ? [`E-mail: ${email}`] : []), ...extras, ...(otp && own.otp ? [`One-time code: ${own.otp}`] : [])]);

            return [login, ...authenticator(name, otp || own.otp, username || email)];
        }
        case 'note': return [item('note', name, { text: note }, lines())];
        case 'alias': return [item('note', name, { text: note }, lines(...(aliasEmail ? [`Alias: ${aliasEmail}`] : [])))];
        case 'creditCard': return [item('card', name, {
            holder: text(content.cardholderName),
            number: text(content.number),
            cvc: text(content.verificationNumber),
            expiry: expiry(text(content.expirationDate)),
            pin: text(content.pin),
            note,
        }, lines())];
        case 'identity': {
            const address = ['streetAddress', 'zipOrPostalCode', 'city', 'stateOrProvince', 'countryOrRegion'];
            const used = ['fullName', 'email', 'phoneNumber', 'birthdate', ...address];
            const birthday = text(content.birthdate);
            const isDate = /^\d{4}-\d{2}-\d{2}$/.test(birthday);

            return [item('contact', name, {
                name: text(content.fullName),
                email: text(content.email),
                phone: text(content.phoneNumber),
                address: address.map((key) => text(content[key])).filter((v) => v !== '').join('\n'),
                birthday: isDate ? birthday : '',
                note,
            }, lines(...(birthday && !isDate ? [`Date of birth: ${birthday}`] : []), ...leftover(content, used)))];
        }
        case 'sshKey': return [item('ssh', name, { private: text(content.privateKey), public: text(content.publicKey), note }, lines())];
        case 'wifi': return [item('wifi', name, { network: text(content.ssid), password: text(content.password), note }, lines())];
        default: return [item('note', name, { text: note }, lines(...leftover(content, ['sections'])))];
    }
}

/** OwnPass has no vaults to put items in, so the name of theirs is kept with the item. */
function keepVault(converted: ImportItem, vault: string): void {
    const field = converted.type === 'note' ? 'text' : 'note';
    converted.fields[field] = [converted.fields[field], `Vault: ${vault}`].filter(Boolean).join('\n');
}

/** data.json of a Proton Pass export. */
export function readProtonJson(data: Record<string, unknown>): ImportFile {
    if (data.encrypted === true) throw new Error('This export is encrypted. Export from Proton Pass again without a password.');

    const vaults = Object.values(isObject(data.vaults) ? data.vaults : {}).filter(isObject);
    const items: ImportItem[] = [];
    let trashed = 0;
    let passkeys = 0;
    let files = 0;
    for (const vault of vaults) {
        for (const raw of list(vault.items)) {
            if (!isObject(raw) || !isObject(raw.data)) continue;
            if (raw.state === TRASHED) {
                trashed++;
                continue;
            }
            const converted = convert(raw.data, text(raw.aliasEmail));
            if (vaults.length > 1) converted.forEach((made) => keepVault(made, text(vault.name)));
            items.push(...converted);
            if (isObject(raw.data.content) && list(raw.data.content.passkeys).length) passkeys++;
            if (list(raw.files).length) files++;
        }
    }

    const warnings: string[] = [];
    if (trashed) warnings.push(`${count(trashed, 'item')} in the trash will be left out.`);
    if (passkeys) warnings.push(`Passkeys cannot be imported. ${count(passkeys, 'login')} had one.`);
    if (files) warnings.push(`Attachments cannot be imported. ${count(files, 'item')} had them.`);

    return { source: 'Proton Pass', items, warnings };
}

/** The CSV export of Proton Pass. It has less in it than the ZIP: no extra fields. */
export function readProtonCsv(rows: string[][]): ImportFile {
    const records = csvRecords(rows);
    const severalVaults = new Set(records.map((r) => r.vault)).size > 1;
    const items = records.flatMap((row) => {
        const type = row.type ?? '';
        let content: Record<string, unknown> = {};
        let note = row.note ?? '';
        // Cards and identities put all of their content in the note column, as JSON.
        if (type === 'creditCard' || type === 'identity') {
            try {
                const parsed: unknown = JSON.parse(note);
                if (isObject(parsed)) {
                    content = parsed;
                    note = text(parsed.note);
                    delete content.note;
                }
            } catch {
                // Not JSON after all: it stays the note.
            }
        } else {
            content = { itemEmail: row.email, itemUsername: row.username, password: row.password, totpUri: row.totp, urls: (row.url ?? '').split(', ') };
        }
        const converted = convert({ type, metadata: { name: row.name, note }, content: type === 'alias' || type === 'note' ? {} : content }, row.email ?? '');
        if (severalVaults && row.vault) converted.forEach((made) => keepVault(made, row.vault as string));

        return converted;
    });

    return { source: 'Proton Pass', items, warnings: ['A CSV file from Proton Pass leaves out your extra fields. The ZIP export keeps them.'] };
}
