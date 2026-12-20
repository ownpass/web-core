const END = 0x06054b50;
const ENTRY = 0x02014b50;
const DAMAGED = 'This ZIP file is damaged or of a kind that cannot be read.';

async function inflate(data: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'));

    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The files of a ZIP archive, read only when asked for. ZIP64 and encrypted entries are not supported. */
export function zipEntries(bytes: Uint8Array): Map<string, () => Promise<Uint8Array>> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = bytes.length - 22;
    while (end >= 0 && view.getUint32(end, true) !== END) end--;
    if (end < 0) throw new Error(DAMAGED);

    const entries = new Map<string, () => Promise<Uint8Array>>();
    let at = view.getUint32(end + 16, true);
    for (let i = view.getUint16(end + 10, true); i > 0; i--) {
        if (at + 46 > bytes.length || view.getUint32(at, true) !== ENTRY) throw new Error(DAMAGED);
        const method = view.getUint16(at + 10, true);
        const size = view.getUint32(at + 20, true);
        const nameLength = view.getUint16(at + 28, true);
        const local = view.getUint32(at + 42, true);
        const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));

        entries.set(name, async () => {
            // The local header repeats the name and may have extra bytes of its own.
            const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
            const data = bytes.subarray(start, start + size);
            if (method === 0) return data;
            if (method === 8) return inflate(data);

            throw new Error(DAMAGED);
        });
        at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }

    return entries;
}
