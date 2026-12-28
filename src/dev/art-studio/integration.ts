/*
 * Adds /studio and its endpoints to `astro dev` only; `astro build` never sees
 * them, so the deployed site has no page or function that writes files.
 */
import { type EventEmitter, once } from "node:events";
import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import { ART_MEDIA, ART_SUBJECTS, type ArtData, type ArtEntry } from "../../config/art";
import { formatArtJson } from "./format";

const PIECE_FILE = /\.(png|jpe?g|webp)$/i;
const PREP_FILE = /^[\w.-]+\.(png|jpe?g|webp)$/;
const INPUT_FORMATS = new Set(["png", "jpeg", "webp", "tiff"]);
// Long edge of a stored original: past what the zoom viewer shows, short of camera-sensor sizes.
const MAX_EDGE = 4096;
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const MAX_BODY = 300 * 1024 * 1024;
const ART_JSON = "src/config/art.json";
const TRASH_DIR = ".art-trash";
const TRASH_LIST = "trash.json";

class BadRequest extends Error {}

// Astro loads this file through a Vite runner that closes after startup, so a
// dynamic import() here fails at request time; Node's require doesn't go through it.
const require = createRequire(import.meta.url);
const sharp = (input: Buffer | string) =>
    (require("sharp") as typeof import("sharp").default)(input);

/** The part of Vite's dev server the studio uses; vite isn't a direct dependency to import types from. */
interface DevServer {
    middlewares: {
        use(path: string, handler: (req: IncomingMessage, res: ServerResponse) => void): void;
    };
    watcher: EventEmitter;
}

interface TrashItem {
    /** The file's name inside .art-trash. */
    id: string;
    key: string;
    entry: ArtEntry | null;
    /** Position in Selected Work when deleted, or -1. */
    selectedIndex: number;
    deletedAt: string;
}

export default function artStudio(): AstroIntegration {
    let enabled = false;
    return {
        name: "art-studio",
        hooks: {
            "astro:config:setup": ({ command, config, injectRoute, updateConfig }) => {
                if (command !== "dev") return;
                enabled = true;
                injectRoute({
                    pattern: "/studio",
                    entrypoint: "./src/dev/art-studio/Studio.astro",
                });
                updateConfig({ vite: { plugins: [studioApi(fileURLToPath(config.root))] } });
            },
            "astro:server:start": ({ address, logger }) => {
                if (enabled) logger.info(`Art studio: http://localhost:${address.port}/studio`);
            },
        },
    };
}

function studioApi(root: string) {
    return {
        name: "art-studio-api",
        configureServer(server: DevServer) {
            server.middlewares.use("/__studio", (req, res) => {
                handle(new Studio(root, server.watcher), req, res).catch((error: Error) => {
                    const known = error instanceof BadRequest || error instanceof SyntaxError;
                    send(res, known ? 400 : 500, { error: error.message });
                });
            });
        },
    };
}

// Every change reads art.json, edits it and writes it back; running them one at
// a time keeps two overlapping requests from dropping each other's changes.
let writes: Promise<unknown> = Promise.resolve();
const oneAtATime = <T>(task: () => Promise<T>): Promise<T> => {
    const run = writes.then(task, task);
    writes = run.catch(() => {});
    return run;
};

async function handle(studio: Studio, req: IncomingMessage, res: ServerResponse) {
    const forbidden = () =>
        send(res, 403, {
            error: "The studio only accepts requests from its own page on this computer.",
        });
    if (!LOOPBACK.has(req.socket.remoteAddress ?? "")) return forbidden();
    // Vite's dev CORS lets any other localhost page read replies and send custom headers.
    const site = req.headers["sec-fetch-site"];
    const origin = req.headers.origin;
    if ((site && site !== "same-origin") || (origin && origin !== `http://${req.headers.host}`)) {
        return forbidden();
    }
    const url = new URL(`http://studio${req.url}`);

    // Reads only; another site can neither see the JSON nor do anything with a thumbnail.
    if (req.method === "GET") {
        if (url.pathname === "/trash") return send(res, 200, await studio.readTrash());
        if (url.pathname === "/trash-thumb") {
            const thumb = await studio.trashThumb(url.searchParams.get("id"));
            if (!thumb) return send(res, 404, { error: "Not found" });
            res.setHeader("Content-Type", "image/webp");
            return res.end(thumb);
        }
        return send(res, 404, { error: "Not found" });
    }

    // Changes need this header, which a cross-site form can't send.
    if (req.headers["x-art-studio"] !== "1") return forbidden();
    if (req.method !== "POST") return send(res, 405, { error: "POST only" });
    if (Number(req.headers["content-length"] ?? 0) > MAX_BODY) {
        throw new BadRequest("That upload is over 300 MB.");
    }

    const request = new Request(url, {
        method: "POST",
        headers: { "content-type": req.headers["content-type"] ?? "" },
        body: Readable.toWeb(req) as ReadableStream,
        duplex: "half",
    } as RequestInit);

    const routes: Record<string, () => Promise<unknown>> = {
        "/save": async () => studio.save(await request.json()),
        "/upload": async () => studio.upload(await request.formData()),
        "/delete": async () => studio.trash(await request.json()),
        "/restore": async () => studio.restore(await request.json()),
        "/prep": async () => studio.addPrep(await request.formData()),
        "/prep-remove": async () => studio.removePrep(await request.json()),
    };
    const route = routes[url.pathname];
    if (!route) return send(res, 404, { error: "Not found" });
    send(res, 200, await oneAtATime(route));
}

function send(res: ServerResponse, status: number, body: unknown) {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(body));
}

const ignoreMissing = (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
};

const exists = (file: string) =>
    fs.stat(file).then(
        (stat) => stat.isFile(),
        () => false,
    );

/** A real calendar date in YYYY-MM-DD form. */
function isDate(value: unknown): value is string {
    const match = typeof value === "string" ? value.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
    if (!match) return false;
    const date = new Date(Date.UTC(+match[1], +match[2] - 1, +match[3]));
    return date.getUTCMonth() === +match[2] - 1 && date.getUTCDate() === +match[3];
}

/** An art.json entry, checked and tidied; null when there's nothing to keep. */
function artEntry(label: string, raw: any): ArtEntry | null {
    const { title = "", subjects = [], alt = "", story = "", prep = [], published } = raw ?? {};
    if (
        typeof title !== "string" ||
        !Array.isArray(subjects) ||
        typeof alt !== "string" ||
        typeof story !== "string" ||
        !Array.isArray(prep) ||
        !prep.every(
            (p: any) =>
                typeof p?.file === "string" &&
                PREP_FILE.test(p.file) &&
                (p.label === undefined || typeof p.label === "string"),
        )
    ) {
        throw new BadRequest(`Bad entry for ${label}.`);
    }
    const subjectOrder = Object.keys(ART_SUBJECTS);
    const unknown = subjects.filter((s: unknown) => !subjectOrder.includes(s as string));
    if (unknown.length > 0) {
        throw new BadRequest(`Unknown category ${unknown.join(", ")} on ${label}.`);
    }
    if (published !== undefined && !isDate(published)) {
        throw new BadRequest(`Bad publish date on ${label}.`);
    }

    const entry: ArtEntry = {};
    if (title.trim()) entry.title = title.trim();
    const ordered = subjectOrder.filter((s) => subjects.includes(s));
    if (ordered.length > 0) entry.subjects = ordered;
    if (alt.trim()) entry.alt = alt.trim();
    if (story.trim()) entry.story = story.trim();
    if (prep.length > 0) {
        entry.prep = prep.map(({ file, label }: { file: string; label?: string }) =>
            label?.trim() ? { file, label: label.trim() } : { file },
        );
    }
    if (published) entry.published = published;
    return Object.keys(entry).length > 0 ? entry : null;
}

/** Drops categories since removed from ART_SUBJECTS, which artEntry would refuse. */
const withKnownSubjects = (entry: ArtEntry): ArtEntry => ({
    ...entry,
    subjects: entry.subjects?.filter((s) => Object.hasOwn(ART_SUBJECTS, s)),
});

const stem = (file: string) => file.replace(/\.[^.]+$/, "");

/** "2026-11-30", or the next "-N" after any piece already on that day (an unsuffixed one counts as 1). */
async function freeStem(dir: string, date: string) {
    const stems = (await fs.readdir(dir)).map(stem);
    const sameDay = stems
        .filter((stem) => stem === date || stem.startsWith(`${date}-`))
        .map((stem) => (stem === date ? 1 : Number(stem.slice(date.length + 1)) || 1));
    return sameDay.length === 0 ? date : `${date}-${Math.max(...sameDay) + 1}`;
}

/** A stored copy of an upload: WebP, lossless when the source was, without its metadata. */
async function toWebp(file: File) {
    const bytes = Buffer.from(await file.arrayBuffer());
    const { format } = await sharp(bytes)
        .metadata()
        .catch(() => ({ format: undefined }));
    if (!format || !INPUT_FORMATS.has(format)) {
        throw new BadRequest(`${file.name} isn't a PNG, JPEG, WebP or TIFF.`);
    }
    const lossless =
        format === "png" || format === "tiff" || (format === "webp" && isLosslessWebp(bytes));
    // rotate() applies the camera's orientation; sharp drops the rest of the metadata, GPS included.
    return sharp(bytes)
        .rotate()
        .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: "inside", withoutEnlargement: true })
        .webp(lossless ? { lossless: true } : { quality: 90, smartSubsample: true })
        .toBuffer();
}

/** WebP stores lossless images in a VP8L chunk and lossy ones in VP8. */
function isLosslessWebp(bytes: Buffer) {
    for (let at = 12; at + 8 <= bytes.length;) {
        const type = bytes.toString("ascii", at, at + 4);
        if (type === "VP8L") return true;
        if (type === "VP8 ") return false;
        const size = bytes.readUInt32LE(at + 4);
        at += 8 + size + (size & 1);
    }
    return false;
}

class Studio {
    constructor(
        private root: string,
        private watcher: EventEmitter,
    ) {}

    private asset = (key: string) => path.join(this.root, "src/assets", key);
    /** src/assets/prep/<medium>/<file name without extension>/ */
    private prepDir = (key: string) =>
        path.join(this.root, "src/assets/prep", key.replace(/\.[^.]+$/, ""));
    private trashFile = (name: string) => path.join(this.root, TRASH_DIR, name);

    /**
     * Resolves once Vite notices a file is gone, about 0.1s later. Writing art.json reloads
     * the page, which would still show the file if that came first. Call before moving it.
     */
    private removalNoticed = () =>
        once(this.watcher, "unlink", { signal: AbortSignal.timeout(1000) }).catch(() => {});

    private async isPiece(key: unknown): Promise<boolean> {
        if (typeof key !== "string") return false;
        const parts = key.split("/");
        if (parts.length !== 2) return false;
        const [medium, file] = parts;
        return (
            Object.hasOwn(ART_MEDIA, medium) &&
            !file.includes("\\") &&
            !file.startsWith(".") &&
            PIECE_FILE.test(file) &&
            (await exists(this.asset(key)))
        );
    }

    private async read(): Promise<ArtData> {
        return JSON.parse(await fs.readFile(path.join(this.root, ART_JSON), "utf8"));
    }

    /** Writes art.json sorted, leaving out missing files and unknown categories so the build never trips on them. */
    private async write({ selected, pieces }: ArtData) {
        const kept: ArtData = { selected: [], pieces: {} };
        for (const key of selected) {
            if (!kept.selected.includes(key) && (await this.isPiece(key))) kept.selected.push(key);
        }
        for (const key of Object.keys(pieces).sort()) {
            if (!(await this.isPiece(key))) continue;
            const prep = [];
            for (const item of pieces[key].prep ?? []) {
                if (await exists(path.join(this.prepDir(key), item.file))) prep.push(item);
            }
            const entry = artEntry(key, { ...withKnownSubjects(pieces[key]), prep });
            if (entry) kept.pieces[key] = entry;
        }
        await fs.writeFile(path.join(this.root, ART_JSON), formatArtJson(kept));
    }

    /** Applies only what the page changed, so edits made elsewhere since it loaded survive. */
    async save(input: any) {
        const changes = input?.pieces ?? {};
        if (typeof changes !== "object" || (input.selected && !Array.isArray(input.selected))) {
            throw new BadRequest("Expected { pieces, selected? }.");
        }
        const data = await this.read();
        for (const [key, raw] of Object.entries(changes)) {
            if (!(await this.isPiece(key))) throw new BadRequest(`No artwork at ${key}.`);
            const entry = artEntry(key, raw);
            if (entry) data.pieces[key] = entry;
            else delete data.pieces[key];
        }
        if (input.selected) {
            for (const key of input.selected) {
                if (!(await this.isPiece(key))) {
                    throw new BadRequest(`Selected Work names a missing file: ${key}`);
                }
            }
            data.selected = input.selected;
        }
        await this.write(data);
        return { ok: true };
    }

    async upload(form: FormData) {
        const files = form.getAll("files").filter((f): f is File => f instanceof File);
        const meta: { medium: string; date: string; title?: string; subjects?: string[] }[] =
            JSON.parse(String(form.get("meta") ?? "[]"));
        if (files.length === 0 || files.length !== meta.length) {
            throw new BadRequest("Nothing to upload.");
        }

        // Convert and check everything before writing anything, so a bad file doesn't leave half an upload.
        const ready: { medium: string; date: string; webp: Buffer; entry: ArtEntry | null }[] = [];
        for (const [i, file] of files.entries()) {
            const { medium, date, title, subjects } = meta[i];
            if (!Object.hasOwn(ART_MEDIA, medium)) {
                throw new BadRequest(`Pick a medium for ${file.name}.`);
            }
            if (!isDate(date)) throw new BadRequest(`Bad date for ${file.name}.`);
            const entry = artEntry(file.name, { title, subjects });
            ready.push({ medium, date, webp: await toWebp(file), entry });
        }

        const data = await this.read();
        const keys: string[] = [];
        for (const { medium, date, webp, entry } of ready) {
            const dir = path.join(this.root, "src/assets", medium);
            const file = `${await freeStem(dir, date)}.webp`;
            await fs.writeFile(path.join(dir, file), webp, { flag: "wx" });
            const key = `${medium}/${file}`;
            keys.push(key);
            if (entry) data.pieces[key] = entry;
        }
        await this.write(data);
        return { keys };
    }

    async readTrash(): Promise<TrashItem[]> {
        return fs.readFile(this.trashFile(TRASH_LIST), "utf8").then(JSON.parse, () => []);
    }

    private async writeTrash(items: TrashItem[]) {
        await fs.mkdir(path.join(this.root, TRASH_DIR), { recursive: true });
        await fs.writeFile(this.trashFile(TRASH_LIST), `${JSON.stringify(items, null, 4)}\n`);
    }

    /** Source files that name this piece directly, like the share card or the lessons page. */
    private async referencesTo(key: string) {
        const found: string[] = [];
        const walk = async (dir: string): Promise<void> => {
            for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    if (entry.name !== "assets") await walk(full);
                } else if (
                    /\.(astro|[jt]sx?|mdx?)$/.test(entry.name) &&
                    (await fs.readFile(full, "utf8")).includes(key)
                ) {
                    found.push(path.relative(this.root, full));
                }
            }
        };
        await walk(path.join(this.root, "src"));
        return found;
    }

    async trash(input: any) {
        const key = input?.key;
        if (!(await this.isPiece(key))) throw new BadRequest(`No artwork at ${key}.`);
        const usedIn = await this.referencesTo(key);
        if (usedIn.length > 0) {
            const verb = usedIn.length > 1 ? "use" : "uses";
            throw new BadRequest(
                `${key} can't be deleted while ${usedIn.join(" and ")} ${verb} it.`,
            );
        }

        const data = await this.read();
        const items = await this.readTrash();
        const id = `${Date.now()}-${key.replace("/", "-")}`;
        await fs.mkdir(path.join(this.root, TRASH_DIR), { recursive: true });
        const noticed = this.removalNoticed();
        await fs.rename(this.asset(key), this.trashFile(id));
        await fs.rename(this.prepDir(key), this.trashFile(`${id}.prep`)).catch(ignoreMissing);
        await this.writeTrash([
            {
                id,
                key,
                entry: data.pieces[key] ?? null,
                selectedIndex: data.selected.indexOf(key),
                deletedAt: new Date().toISOString(),
            },
            ...items,
        ]);
        await noticed;
        // write() drops the entry and the Selected Work spot now that the file is gone.
        await this.write(data);
        return { id };
    }

    async restore(input: any) {
        const items = await this.readTrash();
        const item = items.find((i) => i.id === input?.id);
        if (!item) throw new BadRequest("That piece isn't in the trash anymore.");
        const taken = await fs.readdir(path.dirname(this.asset(item.key)));
        const clash = taken.find((file) => stem(file) === stem(path.basename(item.key)));
        if (clash) {
            throw new BadRequest(
                `Can't restore ${item.key}: ${path.dirname(item.key)}/${clash} has the same name.`,
            );
        }
        const prepDir = this.prepDir(item.key);
        if (await fs.stat(prepDir).catch(() => null)) {
            throw new BadRequest(
                `Can't restore ${item.key}: ${path.relative(this.root, prepDir)} already exists.`,
            );
        }

        const entry = item.entry ? artEntry(item.key, withKnownSubjects(item.entry)) : null;
        await fs.rename(this.trashFile(item.id), this.asset(item.key));
        await fs.mkdir(path.dirname(prepDir), { recursive: true });
        await fs.rename(this.trashFile(`${item.id}.prep`), prepDir).catch(ignoreMissing);

        const data = await this.read();
        if (entry) data.pieces[item.key] = entry;
        if (item.selectedIndex >= 0 && !data.selected.includes(item.key)) {
            data.selected.splice(Math.min(item.selectedIndex, data.selected.length), 0, item.key);
        }
        await this.write(data);
        await this.writeTrash(items.filter((i) => i.id !== item.id));
        return { key: item.key };
    }

    /** Adds images to a piece's prep work, after any it already has. */
    async addPrep(form: FormData) {
        const key = form.get("key");
        if (!(await this.isPiece(key))) throw new BadRequest(`No artwork at ${key}.`);
        const files = form.getAll("files").filter((f): f is File => f instanceof File);
        if (files.length === 0) throw new BadRequest("Nothing to upload.");
        const converted = await Promise.all(files.map(toWebp));

        const dir = this.prepDir(key as string);
        await fs.mkdir(dir, { recursive: true });
        const taken = (await fs.readdir(dir)).map((file) => parseInt(file, 10) || 0);
        let next = Math.max(0, ...taken) + 1;
        const data = await this.read();
        const entry = data.pieces[key as string] ?? {};
        const prep = [...(entry.prep ?? [])];
        for (const webp of converted) {
            const file = `${next++}.webp`;
            await fs.writeFile(path.join(dir, file), webp, { flag: "wx" });
            prep.push({ file });
        }
        data.pieces[key as string] = { ...entry, prep };
        await this.write(data);
        return { ok: true };
    }

    /** Moves one prep image into .art-trash; there's no restore button for these. */
    async removePrep(input: any) {
        const { key, file } = input ?? {};
        if (!(await this.isPiece(key))) throw new BadRequest(`No artwork at ${key}.`);
        if (typeof file !== "string" || !PREP_FILE.test(file)) throw new BadRequest("Bad file.");
        const source = path.join(this.prepDir(key), file);
        if (!(await exists(source))) throw new BadRequest(`${file} isn't in ${key}'s prep work.`);
        await fs.mkdir(path.join(this.root, TRASH_DIR), { recursive: true });
        const noticed = this.removalNoticed();
        await fs.rename(
            source,
            this.trashFile(`${Date.now()}-prep-${key.replace("/", "-")}-${file}`),
        );
        await noticed;
        // write() drops the entry's reference now that the file is gone.
        await this.write(await this.read());
        return { ok: true };
    }

    async trashThumb(id: string | null) {
        const item = (await this.readTrash()).find((i) => i.id === id);
        if (!item) return null;
        return sharp(this.trashFile(item.id))
            .rotate()
            .resize(240, 240, { fit: "inside" })
            .webp({ quality: 70 })
            .toBuffer();
    }
}
