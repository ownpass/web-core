import type { Folders } from './folders.ts';
import type { Item, Vault } from './vault.ts';

export interface ExportItem {
    id: string;
    type: string;
    name: string;
    fields: Record<string, string>;
    /** The names of the folders it is in, from the top down. */
    folder?: string[];
    /** Payload keys written by another client that this one does not know. */
    extra?: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
}

/** The vault entries in readable form. It holds secrets in plain text and no keys. */
export interface VaultExport {
    format: 'ownpass-export';
    version: 1;
    exportedAt: string;
    items: ExportItem[];
}

export interface Export {
    file: VaultExport;
    /** False when the vault holds records that are not in the file: unreadable, or held back after a key change. */
    complete: boolean;
}

const entry = ({ id, type, name, fields, extra, createdAt, updatedAt }: Item, folders?: Folders): ExportItem => {
    // Group membership is about sharing, not part of the entry.
    const { sharing: _sealed, ...kept } = extra;

    const folder = folders?.path(folders.folderOf(id)).map((f) => f.name) ?? [];

    return { id, type, name, fields: { ...fields }, ...(folder.length ? { folder } : {}), ...(Object.keys(kept).length ? { extra: kept } : {}), createdAt, updatedAt };
};

/** Builds the export from a vault that was just synced. */
export function buildExport(vault: Vault, folders?: Folders, now = new Date()): Export {
    return {
        file: {
            format: 'ownpass-export',
            version: 1,
            exportedAt: now.toISOString(),
            items: [...vault.items.values()].sort((a, b) => a.name.localeCompare(b.name)).map((item) => entry(item, folders)),
        },
        complete: vault.unreadable.size === 0 && vault.blocked.size === 0,
    };
}
