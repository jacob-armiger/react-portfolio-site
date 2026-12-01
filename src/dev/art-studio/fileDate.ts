/*
 * Best guess at the day a piece was made, for naming an upload: a date in the
 * file's name, else the capture date a camera or phone wrote into it, else when
 * the file was last saved (browsers don't expose a file's creation date).
 */

export type DateSource = "name" | "photo" | "saved";

const pad = (n: number) => String(n).padStart(2, "0");

function validDate(year: number, month: number, day: number) {
    if (year < 1990 || year > 2100) return null;
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return `${year}-${pad(month)}-${pad(day)}`;
}

const NAME_PATTERNS: [RegExp, (m: RegExpMatchArray) => string | null][] = [
    // 2026-04-12, 2026_04_12, 2026.4.12
    [/(?<!\d)(\d{4})[-_.](\d{1,2})[-_.](\d{1,2})(?!\d)/, (m) => validDate(+m[1], +m[2], +m[3])],
    // IMG_20260412_101112, PXL_20260412…
    [
        /(?<!\d)((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/,
        (m) => validDate(+m[1], +m[2], +m[3]),
    ],
    // 1-5-25 or 1-5-2025, month first
    [
        /(?<!\d)(\d{1,2})[-_.](\d{1,2})[-_.](\d{4}|\d{2})(?!\d)/,
        (m) => validDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1], +m[2]),
    ],
];

export function dateFromName(name: string) {
    for (const [pattern, toDate] of NAME_PATTERNS) {
        const match = name.match(pattern);
        const date = match && toDate(match);
        if (date) return date;
    }
    return null;
}

const ascii = (bytes: Uint8Array, at: number, length: number) =>
    String.fromCharCode(...bytes.subarray(at, at + length));

/** The EXIF block (TIFF data) inside a JPEG, PNG or WebP. */
function findExif(bytes: Uint8Array) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
        for (let at = 2; at + 4 < bytes.length && bytes[at] === 0xff;) {
            const marker = bytes[at + 1];
            const size = view.getUint16(at + 2);
            if (marker === 0xe1 && ascii(bytes, at + 4, 4) === "Exif")
                return bytes.subarray(at + 10, at + 2 + size);
            if (marker === 0xda) break;
            at += 2 + size;
        }
    } else if (ascii(bytes, 1, 3) === "PNG") {
        for (let at = 8; at + 8 < bytes.length;) {
            const size = view.getUint32(at);
            const type = ascii(bytes, at + 4, 4);
            if (type === "eXIf") return bytes.subarray(at + 8, at + 8 + size);
            if (type === "IEND") break;
            at += 12 + size;
        }
    } else if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
        for (let at = 12; at + 8 < bytes.length;) {
            const type = ascii(bytes, at, 4);
            const size = view.getUint32(at + 4, true);
            if (type === "EXIF") {
                const data = bytes.subarray(at + 8, at + 8 + size);
                return ascii(data, 0, 4) === "Exif" ? data.subarray(6) : data;
            }
            at += 8 + size + (size & 1);
        }
    }
    return null;
}

/** DateTimeOriginal, else DateTimeDigitized, else DateTime, as YYYY-MM-DD. */
function exifDate(tiff: Uint8Array) {
    const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    const little = ascii(tiff, 0, 2) === "II";
    const u16 = (at: number) => view.getUint16(at, little);
    const u32 = (at: number) => view.getUint32(at, little);
    const readIfd = (offset: number) => {
        const entries = new Map<number, number>();
        for (let i = 0, count = u16(offset); i < count; i++)
            entries.set(u16(offset + 2 + i * 12), offset + 2 + i * 12);
        return entries;
    };
    const text = (entry: number) => {
        const count = u32(entry + 4);
        return ascii(tiff, count > 4 ? u32(entry + 8) : entry + 8, count);
    };

    const ifd0 = readIfd(u32(4));
    const exifPointer = ifd0.get(0x8769);
    const exif =
        exifPointer === undefined ? new Map<number, number>() : readIfd(u32(exifPointer + 8));
    for (const entry of [exif.get(0x9003), exif.get(0x9004), ifd0.get(0x0132)]) {
        const match = entry === undefined ? null : text(entry).match(/^(\d{4}):(\d{2}):(\d{2})/);
        const date = match && validDate(+match[1], +match[2], +match[3]);
        if (date) return date;
    }
    return null;
}

export async function photoDate(file: Blob) {
    try {
        const tiff = findExif(new Uint8Array(await file.arrayBuffer()));
        return tiff ? exifDate(tiff) : null;
    } catch {
        return null;
    }
}

export async function guessDate(file: File): Promise<{ date: string; source: DateSource }> {
    const named = dateFromName(file.name);
    if (named) return { date: named, source: "name" };
    const taken = await photoDate(file);
    if (taken) return { date: taken, source: "photo" };
    const saved = new Date(file.lastModified);
    return {
        date: `${saved.getFullYear()}-${pad(saved.getMonth() + 1)}-${pad(saved.getDate())}`,
        source: "saved",
    };
}
