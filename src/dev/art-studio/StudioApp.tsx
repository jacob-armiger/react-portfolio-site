import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ART_PROJECTS } from "../../config/art";
import { guessDate, type DateSource } from "./fileDate";

export interface StudioPiece {
    key: string;
    medium: string;
    date: string;
    thumb: string;
    full: string;
    title: string;
    subjects: string[];
    alt: string;
    story: string;
    /** In viewer order, each with a small preview. */
    prep: { file: string; label: string; thumb: string }[];
    /** Alt text the site generates when none is written, before any title. */
    generatedAlt: string;
    published?: string;
}

interface Option {
    key: string;
    label: string;
}

interface Props {
    pieces: StudioPiece[];
    selected: string[];
    media: Option[];
    subjects: Option[];
    problems: string[];
}

type PrepItem = { file: string; label: string };
type Entry = { title: string; subjects: string[]; alt: string; story: string; prep: PrepItem[] };

interface Draft {
    selected: string[];
    pieces: Record<string, Entry>;
}

/** Kept between visits: only the edits, so changes made elsewhere since aren't overwritten. */
interface StoredDraft {
    pieces: Record<string, Entry>;
    selected?: string[];
    /** Selected Work as saved when the reorder started. */
    selectedBase?: string[];
}

/** A note shown once after the reload that follows a save, upload, delete or restore. */
interface Flash {
    text: string;
    /** A just-deleted piece the note offers to bring back. */
    undoKey?: string;
    newKeys?: string[];
    /** Every piece before an upload; anything else after the reload is new. */
    knownKeys?: string[];
    at?: number;
}

// One change can set off several reloads (each file written triggers one), so a
// note stays up for any load within this window instead of only the first.
const FLASH_LIFETIME = 15_000;

interface QueuedUpload {
    id: number;
    file: File;
    preview: string;
    medium: string;
    date: string;
    dateSource: DateSource | "you";
    title: string;
    subjects: string[];
}

interface TrashItem {
    id: string;
    key: string;
    entry: { title?: string } | null;
    deletedAt: string;
}

const DRAFT_KEY = "art-studio:draft";
const FLASH_KEY = "art-studio:flash";
const MEDIUM_KEY = "art-studio:medium";
// The studio endpoints refuse changes without this header.
const STUDIO_HEADERS = { "X-Art-Studio": "1" };
const UPLOADABLE = /\.(png|jpe?g|webp|tiff?)$/i;

const DATE_SOURCE: Record<QueuedUpload["dateSource"], string> = {
    name: "date from the file name",
    photo: "date the photo was taken",
    saved: "date the file was last saved; check it",
    you: "date you set",
};

const fileName = (key: string) => key.split("/")[1];
const cardId = (key: string) => `piece-${key.replace(/[^\w-]/g, "-")}`;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Matches generatedAlt in utils/artPiece.ts. */
const altWithTitle = (generated: string, title: string) =>
    title.trim()
        ? `${title.trim()}, ${generated[0].toLowerCase()}${generated.slice(1)}`
        : generated;

/** What the server turns each kind of file into. */
const conversion = (file: File) =>
    /\.(png|tiff?)$/i.test(file.name)
        ? "lossless WebP"
        : /\.webp$/i.test(file.name)
          ? "WebP"
          : "WebP, quality 90";

async function post(path: string, init: RequestInit) {
    const res = await fetch(path, {
        method: "POST",
        ...init,
        headers: { ...STUDIO_HEADERS, ...init.headers },
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(result.error ?? res.statusText);
    return result;
}

const postJson = (path: string, body: unknown) =>
    post(path, { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/**
 * Runs a change, then reloads to show what's on disk. The note is stored first because
 * the dev server reloads this page on its own when files change, often before the reply.
 */
async function changeThenReload(flash: Flash, request: () => Promise<unknown>) {
    sessionStorage.setItem(FLASH_KEY, JSON.stringify({ ...flash, at: Date.now() }));
    try {
        await request();
    } catch (error) {
        sessionStorage.removeItem(FLASH_KEY);
        throw error;
    }
    location.reload();
}

function readFlash(): Flash | null {
    try {
        const flash: Flash | null = JSON.parse(sessionStorage.getItem(FLASH_KEY) ?? "null");
        if (flash && Date.now() - (flash.at ?? 0) < FLASH_LIFETIME) return flash;
    } catch {}
    sessionStorage.removeItem(FLASH_KEY);
    return null;
}

function storeDraft(draft: Draft, saved: Draft) {
    const pieces = Object.fromEntries(
        Object.entries(draft.pieces).filter(([key, entry]) => !same(entry, saved.pieces[key])),
    );
    const reordered = !same(draft.selected, saved.selected);
    if (!reordered && Object.keys(pieces).length === 0) {
        localStorage.removeItem(DRAFT_KEY);
        return;
    }
    const stored: StoredDraft = reordered
        ? { pieces, selected: draft.selected, selectedBase: saved.selected }
        : { pieces };
    localStorage.setItem(DRAFT_KEY, JSON.stringify(stored));
}

/** Saved state with any stored edits laid over it. */
function restoreDraft(saved: Draft): Draft {
    try {
        const stored = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null") as StoredDraft | null;
        if (!stored) return saved;
        const exists = (key: string) => key in saved.pieces;
        const pieces = { ...saved.pieces };
        for (const [key, entry] of Object.entries(stored.pieces ?? {})) {
            if (!exists(key)) continue;
            const savedPrep = saved.pieces[key].prep;
            // Prep images added or removed since keep the stored order for the rest.
            const prep = [
                ...(entry.prep ?? []).filter((p) => savedPrep.some((s) => s.file === p.file)),
                ...savedPrep.filter((s) => !(entry.prep ?? []).some((p) => p.file === s.file)),
            ];
            pieces[key] = { ...saved.pieces[key], ...entry, prep };
        }
        let selected = saved.selected;
        if (stored.selected) {
            const base = stored.selectedBase ?? [];
            const mine = stored.selected.filter(exists);
            // Pieces added to Selected Work elsewhere since the reorder go on the end.
            const added = saved.selected.filter(
                (key) => !base.includes(key) && !mine.includes(key),
            );
            selected = [...mine, ...added];
        }
        return { selected, pieces };
    } catch {
        return saved;
    }
}

const button =
    "rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-default disabled:opacity-40";
const primaryButton = `${button} bg-neutral-900 text-white hover:bg-neutral-700`;
const chip = "rounded-full border px-2.5 py-0.5 text-xs";
const chipOn = "border-neutral-900 bg-neutral-900 text-white";
const field =
    "rounded-md border border-neutral-300 px-2 py-1.5 text-sm text-neutral-900 placeholder:text-neutral-400";

const UNTAGGED = "untagged";

interface Filters {
    medium: string;
    /** Every one must match; UNTAGGED is used alone. */
    subjects: string[];
    search: string;
    noAlt: boolean;
    selectedOnly: boolean;
}

const NO_FILTERS: Filters = {
    medium: "all",
    subjects: [],
    search: "",
    noAlt: false,
    selectedOnly: false,
};

// Kept in the URL so they survive the reload after each save.
function filtersFromUrl(media: Option[], subjects: Option[]): Filters {
    const params = new URLSearchParams(location.search);
    const medium = params.get("medium") ?? "";
    const tags = params.get("tags")?.split(",") ?? [];
    return {
        medium: media.some((m) => m.key === medium) ? medium : "all",
        subjects: tags.includes(UNTAGGED)
            ? [UNTAGGED]
            : tags.filter((tag) => subjects.some((s) => s.key === tag)),
        search: params.get("q") ?? "",
        noAlt: params.has("noalt"),
        selectedOnly: params.has("selected"),
    };
}

function filtersToUrl(filters: Filters) {
    const params = new URLSearchParams();
    if (filters.medium !== "all") params.set("medium", filters.medium);
    if (filters.subjects.length) params.set("tags", filters.subjects.join(","));
    if (filters.search) params.set("q", filters.search);
    if (filters.noAlt) params.set("noalt", "1");
    if (filters.selectedOnly) params.set("selected", "1");
    const query = params.toString();
    history.replaceState(null, "", query ? `?${query}` : location.pathname);
}

export default function StudioApp({ pieces, selected, media, subjects, problems }: Props) {
    const saved = useMemo<Draft>(
        () => ({
            selected,
            pieces: Object.fromEntries(
                pieces.map((p) => [
                    p.key,
                    {
                        title: p.title,
                        subjects: p.subjects,
                        alt: p.alt,
                        story: p.story,
                        prep: p.prep.map(({ file, label }) => ({ file, label })),
                    },
                ]),
            ),
        }),
        [pieces, selected],
    );
    const [draft, setDraftState] = useState<Draft>(() => restoreDraft(saved));
    const [restored, setRestored] = useState(() => !same(restoreDraft(saved), saved));
    const [flash, setFlash] = useState<Flash | null>(readFlash);
    const [status, setStatus] = useState<{ saving?: boolean; error?: string }>({});
    const [filters, setFilters] = useState(() => filtersFromUrl(media, subjects));
    const [preview, setPreview] = useState<StudioPiece | null>(null);
    const [highlight, setHighlight] = useState<string | null>(null);

    const editedKeys = new Set(
        pieces.filter((p) => !same(draft.pieces[p.key], saved.pieces[p.key])).map((p) => p.key),
    );
    const orderChanged = !same(draft.selected, saved.selected);
    const changes = editedKeys.size + (orderChanged ? 1 : 0);
    const dirty = changes > 0;
    const newKeys = useMemo(() => {
        const known = flash?.knownKeys;
        const added = known ? pieces.map((p) => p.key).filter((key) => !known.includes(key)) : [];
        return new Set([...(flash?.newKeys ?? []), ...added]);
    }, [flash, pieces]);
    const byKey = useMemo(() => new Map(pieces.map((p) => [p.key, p])), [pieces]);

    useEffect(() => storeDraft(draft, saved), [draft, saved]);
    useEffect(() => filtersToUrl(filters), [filters]);

    useEffect(() => {
        const [first] = newKeys;
        if (first) document.getElementById(cardId(first))?.scrollIntoView({ block: "center" });
        // Once, for the note this page loaded with.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const setDraft = (update: (d: Draft) => Draft) => {
        setDraftState(update);
        setStatus((s) => (s.error ? {} : s));
    };
    const fail = (error: unknown) => setStatus({ error: (error as Error).message });

    const save = async () => {
        if (!dirty || status.saving) return;
        setStatus({ saving: true });
        const changed = Object.fromEntries(
            [...editedKeys].map((key) => [
                key,
                { ...draft.pieces[key], published: byKey.get(key)?.published },
            ]),
        );
        try {
            await changeThenReload({ text: `Saved ${plural(changes, "change")}.` }, async () => {
                await postJson("/__studio/save", {
                    pieces: changed,
                    ...(orderChanged ? { selected: draft.selected } : {}),
                });
                localStorage.removeItem(DRAFT_KEY);
            });
        } catch (error) {
            fail(error);
        }
    };

    const saveRef = useRef(save);
    saveRef.current = save;
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "s") {
                e.preventDefault();
                saveRef.current();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);

    const discard = () => {
        setDraft(() => saved);
        setRestored(false);
    };

    const deletePiece = async (piece: StudioPiece) => {
        const name = fileName(piece.key);
        if (
            !confirm(`Delete ${name}? You can undo it, or restore it later from Recently deleted.`)
        ) {
            return;
        }
        await changeThenReload({ text: `Deleted ${name}.`, undoKey: piece.key }, () =>
            postJson("/__studio/delete", { key: piece.key }),
        ).catch(fail);
    };

    const restore = (item: Pick<TrashItem, "id" | "key">) =>
        changeThenReload({ text: `Restored ${fileName(item.key)}.`, newKeys: [item.key] }, () =>
            postJson("/__studio/restore", { id: item.id }),
        ).catch(fail);

    const undoDelete = async (key: string) => {
        const items: TrashItem[] = await fetch("/__studio/trash").then((res) => res.json());
        const item = items.find((i) => i.key === key);
        if (item) await restore(item);
        else fail(new Error(`${fileName(key)} is no longer in Recently deleted.`));
    };

    const addPrep = (piece: StudioPiece, files: File[]) => {
        const form = new FormData();
        form.append("key", piece.key);
        files.forEach((file) => form.append("files", file));
        return changeThenReload(
            { text: `Added ${plural(files.length, "prep image")} to ${fileName(piece.key)}.` },
            () => post("/__studio/prep", { body: form }),
        ).catch(fail);
    };

    const removePrep = (piece: StudioPiece, file: string) => {
        if (!confirm(`Remove this prep image from ${fileName(piece.key)}?`)) return;
        return changeThenReload({ text: `Removed a prep image from ${fileName(piece.key)}.` }, () =>
            postJson("/__studio/prep-remove", { key: piece.key, file }),
        ).catch(fail);
    };

    const cleanUp = () =>
        changeThenReload({ text: "Cleaned up art.json." }, () =>
            postJson("/__studio/save", { pieces: {} }),
        ).catch(fail);

    const upload = (send: () => Promise<{ keys: string[] }>, count: number) =>
        changeThenReload(
            { text: `Added ${plural(count, "piece")}.`, knownKeys: pieces.map((p) => p.key) },
            send,
        );

    const toggleSelected = (key: string) =>
        setDraft((d) => ({
            ...d,
            selected: d.selected.includes(key)
                ? d.selected.filter((k) => k !== key)
                : [...d.selected, key],
        }));

    const moveSelected = (from: number, to: number) =>
        setDraft((d) => {
            if (to < 0 || to >= d.selected.length || from === to) return d;
            const list = [...d.selected];
            const [item] = list.splice(from, 1);
            list.splice(to, 0, item);
            return { ...d, selected: list };
        });

    const updatePiece = (key: string, change: (entry: Entry) => Partial<Entry>) =>
        setDraft((d) => ({
            ...d,
            pieces: { ...d.pieces, [key]: { ...d.pieces[key], ...change(d.pieces[key]) } },
        }));

    const jumpTo = (key: string) => {
        if (!shown.some((p) => p.key === key)) setFilters(NO_FILTERS);
        setHighlight(key);
        setTimeout(() => {
            document
                .getElementById(cardId(key))
                ?.scrollIntoView({ behavior: "smooth", block: "center" });
        });
        setTimeout(() => setHighlight((current) => (current === key ? null : current)), 2000);
    };

    const query = filters.search.trim().toLowerCase();
    // Filters read the saved state, so a card doesn't vanish mid-edit.
    const matches = (p: StudioPiece, f: Filters) => {
        const entry = saved.pieces[p.key];
        return (
            (f.medium === "all" || p.medium === f.medium) &&
            (f.subjects.includes(UNTAGGED)
                ? entry.subjects.length === 0
                : f.subjects.every((s) => entry.subjects.includes(s))) &&
            (!f.noAlt || !entry.alt) &&
            (!f.selectedOnly || saved.selected.includes(p.key)) &&
            (!query ||
                [p.key, entry.title, entry.alt, entry.story].some((t) =>
                    t.toLowerCase().includes(query),
                ))
        );
    };
    /** How many pieces would show with this change to the filters. */
    const countWith = (change: Partial<Filters>) =>
        pieces.filter((p) => matches(p, { ...filters, ...change })).length;
    const withSubject = (key: string) =>
        key === UNTAGGED
            ? [UNTAGGED]
            : [...new Set([...filters.subjects.filter((s) => s !== UNTAGGED), key])];
    const toggleSubject = (key: string) =>
        setFilters((f) => ({
            ...f,
            subjects:
                key === UNTAGGED
                    ? f.subjects.includes(UNTAGGED)
                        ? []
                        : [UNTAGGED]
                    : toggleIn(
                          f.subjects.filter((s) => s !== UNTAGGED),
                          key,
                      ),
        }));
    const filtered = !same({ ...filters, search: query }, NO_FILTERS);
    const shown = pieces
        .filter((p) => matches(p, filters))
        .sort((a, b) => b.date.localeCompare(a.date));

    return (
        <div className="mx-auto flex max-w-7xl flex-col gap-8 px-4 pb-16 sm:px-6">
            <header className="sticky top-0 z-20 -mx-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-neutral-200 bg-neutral-100/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
                <h1 className="text-lg font-semibold">Art studio</h1>
                <span className="text-sm text-neutral-500">
                    {plural(pieces.length, "piece")} · {draft.selected.length} in Selected Work
                </span>
                <a
                    href="/art"
                    target="_blank"
                    className="text-sm text-neutral-500 underline underline-offset-2 hover:text-neutral-900">
                    Open the art page
                </a>
                <div className="ml-auto flex items-center gap-3">
                    <span
                        role="status"
                        className={`text-sm ${status.error ? "text-red-700" : "text-neutral-500"}`}>
                        {status.error ??
                            (status.saving
                                ? "Saving…"
                                : dirty
                                  ? `${plural(changes, "unsaved change")}`
                                  : "All changes saved")}
                    </span>
                    <button
                        type="button"
                        onClick={discard}
                        disabled={!dirty || status.saving}
                        className={`${button} text-neutral-700 hover:bg-neutral-200`}>
                        Discard
                    </button>
                    <button
                        type="button"
                        onClick={save}
                        disabled={!dirty || status.saving}
                        title="⌘S"
                        className={primaryButton}>
                        Save
                    </button>
                </div>
            </header>

            {flash && (
                <Notice
                    tone="good"
                    onDismiss={() => {
                        sessionStorage.removeItem(FLASH_KEY);
                        setFlash(null);
                    }}>
                    {flash.text}
                    {flash.undoKey && (
                        <button
                            type="button"
                            onClick={() => undoDelete(flash.undoKey!)}
                            className="ml-2 font-medium underline underline-offset-2">
                            Undo
                        </button>
                    )}
                </Notice>
            )}

            {restored && dirty && (
                <Notice tone="warn" onDismiss={() => setRestored(false)}>
                    You have {plural(changes, "unsaved change")} from before.{" "}
                    <button
                        type="button"
                        onClick={discard}
                        className="font-medium underline underline-offset-2">
                        Discard them
                    </button>
                </Notice>
            )}

            {problems.length > 0 && (
                <Notice tone="bad">
                    <p className="font-medium">
                        art.json has entries that don't match the artwork:
                    </p>
                    <ul className="my-1 list-disc pl-5">
                        {problems.map((problem) => (
                            <li key={problem}>{problem}</li>
                        ))}
                    </ul>
                    <button
                        type="button"
                        onClick={cleanUp}
                        className="font-medium underline underline-offset-2">
                        Remove them
                    </button>
                </Notice>
            )}

            <Uploader media={media} subjects={subjects} onUpload={upload} />

            <section className="flex flex-col gap-3">
                <h2 className="font-semibold">
                    Selected Work{" "}
                    <span className="font-normal text-neutral-500">
                        · drag to reorder, click to find the piece below
                    </span>
                </h2>
                <SelectedStrip
                    keys={draft.selected}
                    thumbs={Object.fromEntries(pieces.map((p) => [p.key, p.thumb]))}
                    changed={orderChanged}
                    onMove={moveSelected}
                    onRemove={toggleSelected}
                    onOpen={jumpTo}
                />
            </section>

            <section className="flex flex-col gap-3">
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                    <h2 className="font-semibold">All artwork</h2>
                    <span className="text-sm text-neutral-500">
                        {filtered
                            ? `${shown.length} of ${pieces.length} shown`
                            : plural(pieces.length, "piece")}
                    </span>
                    {filtered && (
                        <button
                            type="button"
                            onClick={() => setFilters(NO_FILTERS)}
                            className="text-sm text-neutral-500 underline underline-offset-2 hover:text-neutral-900">
                            Clear filters
                        </button>
                    )}
                </div>

                <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
                    <aside
                        aria-label="Filters"
                        className="flex flex-col gap-4 rounded-lg bg-white p-3 ring-1 ring-black/5 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:w-56 lg:shrink-0 lg:overflow-y-auto">
                        <input
                            type="search"
                            value={filters.search}
                            onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
                            placeholder="Search titles, files, alt text"
                            aria-label="Search artwork"
                            className={`${field} w-full py-1`}
                        />
                        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-1">
                            <FilterGroup
                                label="Medium"
                                type="radio"
                                options={[{ key: "all", label: "All" }, ...media]}
                                isOn={(key) => filters.medium === key}
                                count={(key) => countWith({ medium: key })}
                                onToggle={(key) => setFilters((f) => ({ ...f, medium: key }))}
                            />
                            <FilterGroup
                                label="Categories"
                                type="checkbox"
                                options={[
                                    ...subjects,
                                    { key: UNTAGGED, label: "Untagged", apart: true },
                                ]}
                                isOn={(key) => filters.subjects.includes(key)}
                                count={(key) => countWith({ subjects: withSubject(key) })}
                                onToggle={toggleSubject}
                            />
                            <FilterGroup
                                label="Show only"
                                type="checkbox"
                                options={[
                                    { key: "selectedOnly", label: "In Selected Work" },
                                    { key: "noAlt", label: "Blank alt text" },
                                ]}
                                isOn={(key) => filters[key as "selectedOnly" | "noAlt"]}
                                count={(key) => countWith({ [key]: true })}
                                onToggle={(key) =>
                                    setFilters((f) => ({
                                        ...f,
                                        [key]: !f[key as "selectedOnly" | "noAlt"],
                                    }))
                                }
                            />
                        </div>
                    </aside>

                    <div className="min-w-0 flex-1">
                        {shown.length === 0 ? (
                            <p className="rounded-lg bg-white p-6 text-center text-sm text-neutral-500 ring-1 ring-black/5">
                                Nothing matches.{" "}
                                <button
                                    type="button"
                                    onClick={() => setFilters(NO_FILTERS)}
                                    className="underline underline-offset-2">
                                    Clear filters
                                </button>
                            </p>
                        ) : (
                            <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-4">
                                {shown.map((piece) => (
                                    <PieceCard
                                        key={piece.key}
                                        piece={piece}
                                        entry={draft.pieces[piece.key]}
                                        mediumLabel={
                                            media.find((m) => m.key === piece.medium)?.label ??
                                            piece.medium
                                        }
                                        subjects={subjects}
                                        edited={editedKeys.has(piece.key)}
                                        isNew={newKeys.has(piece.key)}
                                        highlighted={highlight === piece.key}
                                        isSelected={draft.selected.includes(piece.key)}
                                        onChange={(change) => updatePiece(piece.key, change)}
                                        onToggleSelected={() => toggleSelected(piece.key)}
                                        onDelete={() => deletePiece(piece)}
                                        onPreview={() => setPreview(piece)}
                                        onAddPrep={(files) => addPrep(piece, files)}
                                        onRemovePrep={(file) => removePrep(piece, file)}
                                    />
                                ))}
                            </ul>
                        )}
                    </div>
                </div>
            </section>

            <RecentlyDeleted onRestore={restore} />

            {preview && <Preview piece={preview} onClose={() => setPreview(null)} />}
        </div>
    );
}

function Notice({
    tone,
    onDismiss,
    children,
}: {
    tone: "good" | "warn" | "bad";
    onDismiss?: () => void;
    children: ReactNode;
}) {
    const tones = {
        good: "bg-emerald-50 text-emerald-900 ring-emerald-200",
        warn: "bg-amber-50 text-amber-900 ring-amber-200",
        bad: "bg-red-50 text-red-900 ring-red-200",
    };
    return (
        <div
            className={`flex items-start gap-3 rounded-md px-4 py-3 text-sm ring-1 ${tones[tone]}`}>
            <div className="flex-1">{children}</div>
            {onDismiss && (
                <button
                    type="button"
                    onClick={onDismiss}
                    aria-label="Dismiss"
                    className="opacity-60">
                    ×
                </button>
            )}
        </div>
    );
}

function CategoryChips({
    options,
    value,
    onToggle,
    label,
}: {
    options: Option[];
    value: string[];
    onToggle: (key: string) => void;
    label: string;
}) {
    return (
        <div role="group" aria-label={label} className="flex flex-wrap gap-1">
            {options.map((s) => {
                const on = value.includes(s.key);
                return (
                    <button
                        key={s.key}
                        type="button"
                        aria-pressed={on}
                        onClick={() => onToggle(s.key)}
                        className={`${chip} ${on ? chipOn : "border-neutral-300 text-neutral-600"}`}>
                        {s.label}
                    </button>
                );
            })}
        </div>
    );
}

const isProject = (subject: string) => (ART_PROJECTS.subjects as string[]).includes(subject);

const toggleIn = (list: string[], key: string) =>
    list.includes(key) ? list.filter((k) => k !== key) : [...list, key];

function FilterGroup({
    label,
    type,
    options,
    isOn,
    count,
    onToggle,
}: {
    label: string;
    type: "radio" | "checkbox";
    /** `apart` sets an option off from the ones above it. */
    options: (Option & { apart?: boolean })[];
    isOn: (key: string) => boolean;
    /** Pieces that would show with this option picked. */
    count: (key: string) => number;
    onToggle: (key: string) => void;
}) {
    return (
        <fieldset className="flex min-w-0 flex-col">
            <legend className="mb-1 px-1.5 text-xs font-medium text-neutral-500">{label}</legend>
            {options.map((option) => {
                const on = isOn(option.key);
                const n = count(option.key);
                const off = !on && n === 0;
                return (
                    <label
                        key={option.key}
                        className={`flex items-center gap-2 rounded px-1.5 py-1 text-sm ${off ? "text-neutral-400" : "cursor-pointer hover:bg-neutral-100"} ${option.apart ? "mt-1 border-t border-neutral-100 pt-2" : ""}`}>
                        <input
                            type={type}
                            name={type === "radio" ? label : undefined}
                            checked={on}
                            disabled={off}
                            onChange={() => onToggle(option.key)}
                            className="accent-neutral-900"
                        />
                        <span className={`flex-1 truncate ${on ? "font-medium" : ""}`}>
                            {option.label}
                        </span>
                        <span className="text-xs text-neutral-400 tabular-nums">{n}</span>
                    </label>
                );
            })}
        </fieldset>
    );
}

function PieceCard({
    piece,
    entry,
    mediumLabel,
    subjects,
    edited,
    isNew,
    highlighted,
    isSelected,
    onChange,
    onToggleSelected,
    onDelete,
    onPreview,
    onAddPrep,
    onRemovePrep,
}: {
    piece: StudioPiece;
    entry: Entry;
    mediumLabel: string;
    subjects: Option[];
    edited: boolean;
    isNew: boolean;
    highlighted: boolean;
    isSelected: boolean;
    onChange: (change: (entry: Entry) => Partial<Entry>) => void;
    onToggleSelected: () => void;
    onDelete: () => void;
    onPreview: () => void;
    onAddPrep: (files: File[]) => void;
    onRemovePrep: (file: string) => void;
}) {
    const ring = highlighted
        ? "ring-4 ring-sky-400"
        : edited
          ? "ring-2 ring-amber-500"
          : isNew
            ? "ring-2 ring-emerald-500"
            : "ring-1 ring-black/5";
    return (
        <li
            id={cardId(piece.key)}
            className={`flex scroll-mt-24 flex-col overflow-hidden rounded-lg bg-white shadow-sm transition-shadow ${ring}`}>
            <div className="relative flex h-52 items-center justify-center bg-neutral-200">
                <button
                    type="button"
                    onClick={onPreview}
                    aria-label={`View ${fileName(piece.key)} larger`}
                    className="flex h-full w-full cursor-zoom-in items-center justify-center">
                    <img
                        src={piece.thumb}
                        alt={entry.alt || altWithTitle(piece.generatedAlt, entry.title)}
                        loading="lazy"
                        className="max-h-full max-w-full object-contain"
                    />
                </button>
                {isNew && (
                    <span className="absolute top-2 left-2 rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-medium text-white">
                        New
                    </span>
                )}
                <button
                    type="button"
                    aria-pressed={isSelected}
                    onClick={onToggleSelected}
                    className={`absolute top-2 right-2 ${chip} ${isSelected ? "border-amber-500 bg-amber-400 text-amber-950" : "border-neutral-300 bg-white/90"}`}>
                    {isSelected ? "★ Selected Work" : "☆ Add to Selected"}
                </button>
            </div>
            <div className="flex flex-1 flex-col gap-2.5 p-3">
                <div className="flex items-baseline justify-between gap-2 text-xs text-neutral-500">
                    <span className="truncate font-mono">{fileName(piece.key)}</span>
                    <span>{mediumLabel}</span>
                </div>
                <label className="flex flex-col gap-1 text-xs text-neutral-500">
                    Title
                    <input
                        type="text"
                        value={entry.title}
                        placeholder="Untitled (for finished pieces)"
                        onChange={(e) => onChange(() => ({ title: e.target.value }))}
                        className={`${field} italic placeholder:not-italic`}
                    />
                </label>
                <div className="flex flex-wrap items-center gap-1">
                    <CategoryChips
                        label="Categories"
                        options={subjects}
                        value={entry.subjects}
                        onToggle={(key) =>
                            onChange((e) => ({ subjects: toggleIn(e.subjects, key) }))
                        }
                    />
                    {entry.subjects.length === 0 && (
                        <span className="text-xs text-neutral-400">shows under Other</span>
                    )}
                </div>
                {(entry.subjects.some(isProject) || entry.story) && (
                    <label className="flex flex-col gap-1 text-xs text-neutral-500">
                        Story, shown under the caption
                        <textarea
                            rows={2}
                            value={entry.story}
                            placeholder="Who it was for, or what it's about"
                            onChange={(e) => onChange(() => ({ story: e.target.value }))}
                            className={`${field} resize-y`}
                        />
                    </label>
                )}
                {(entry.subjects.some(isProject) || entry.prep.length > 0) && (
                    <PrepEditor
                        items={entry.prep}
                        thumbs={Object.fromEntries(piece.prep.map((p) => [p.file, p.thumb]))}
                        onChange={(prep) => onChange(() => ({ prep }))}
                        onAdd={onAddPrep}
                        onRemove={onRemovePrep}
                    />
                )}
                <label className="flex flex-col gap-1 text-xs text-neutral-500">
                    Alt text
                    <textarea
                        rows={2}
                        value={entry.alt}
                        placeholder={altWithTitle(piece.generatedAlt, entry.title)}
                        onChange={(e) => onChange(() => ({ alt: e.target.value }))}
                        className={`${field} resize-y`}
                    />
                </label>
                <button
                    type="button"
                    onClick={onDelete}
                    className="self-end text-xs text-neutral-400 hover:text-red-700">
                    Delete
                </button>
            </div>
        </li>
    );
}

function PrepEditor({
    items,
    thumbs,
    onChange,
    onAdd,
    onRemove,
}: {
    items: PrepItem[];
    thumbs: Record<string, string>;
    onChange: (items: PrepItem[]) => void;
    /** Uploads right away, unlike the labels and order, which wait for Save. */
    onAdd: (files: File[]) => void;
    onRemove: (file: string) => void;
}) {
    const move = (from: number, to: number) => {
        const list = [...items];
        const [item] = list.splice(from, 1);
        list.splice(to, 0, item);
        onChange(list);
    };
    return (
        <div className="flex flex-col gap-1.5 text-xs text-neutral-500">
            <span>Prep work, shown beside the piece in the viewer</span>
            {items.length > 0 && (
                <ol className="flex gap-2 overflow-x-auto pb-1">
                    {items.map((item, i) => (
                        <li key={item.file} className="flex w-20 shrink-0 flex-col gap-1">
                            <img
                                src={thumbs[item.file]}
                                alt=""
                                className="h-20 w-20 rounded bg-neutral-200 object-cover"
                            />
                            <input
                                type="text"
                                value={item.label}
                                placeholder={`Prep ${i + 1}`}
                                aria-label={`Label for prep image ${i + 1}`}
                                onChange={(e) =>
                                    onChange(
                                        items.map((other) =>
                                            other === item
                                                ? { ...other, label: e.target.value }
                                                : other,
                                        ),
                                    )
                                }
                                className={`${field} px-1.5 py-0.5 text-xs`}
                            />
                            <div className="flex items-center justify-between">
                                <button
                                    type="button"
                                    onClick={() => move(i, i - 1)}
                                    disabled={i === 0}
                                    aria-label={`Move prep image ${i + 1} earlier`}
                                    className="px-1 disabled:opacity-30">
                                    ←
                                </button>
                                <button
                                    type="button"
                                    onClick={() => onRemove(item.file)}
                                    aria-label={`Remove prep image ${i + 1}`}
                                    className="px-1 hover:text-red-700">
                                    ×
                                </button>
                                <button
                                    type="button"
                                    onClick={() => move(i, i + 1)}
                                    disabled={i === items.length - 1}
                                    aria-label={`Move prep image ${i + 1} later`}
                                    className="px-1 disabled:opacity-30">
                                    →
                                </button>
                            </div>
                        </li>
                    ))}
                </ol>
            )}
            <label className="cursor-pointer self-start rounded-md border border-dashed border-neutral-300 px-2.5 py-1 hover:border-neutral-500 hover:text-neutral-800">
                + Add prep images
                <input
                    type="file"
                    multiple
                    accept="image/png,image/jpeg,image/webp,image/tiff"
                    className="sr-only"
                    onChange={(e) => {
                        const files = Array.from(e.target.files ?? []);
                        e.target.value = "";
                        if (files.length > 0) onAdd(files);
                    }}
                />
            </label>
        </div>
    );
}

function Preview({ piece, onClose }: { piece: StudioPiece; onClose: () => void }) {
    const closeRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        closeRef.current?.focus();
        const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);
    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label={fileName(piece.key)}
            onClick={onClose}
            className="fixed inset-0 z-30 flex cursor-zoom-out flex-col items-center justify-center gap-3 bg-black/85 p-6">
            <img
                src={piece.full}
                alt={piece.alt || altWithTitle(piece.generatedAlt, piece.title)}
                className="min-h-0 max-w-full flex-1 object-contain"
            />
            <span className="font-mono text-xs text-white/70">{piece.key}</span>
            <button
                ref={closeRef}
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="absolute top-4 right-4 rounded-md px-3 py-1 text-2xl text-white">
                ×
            </button>
        </div>
    );
}

function SelectedStrip({
    keys,
    thumbs,
    changed,
    onMove,
    onRemove,
    onOpen,
}: {
    keys: string[];
    thumbs: Record<string, string>;
    changed: boolean;
    onMove: (from: number, to: number) => void;
    onRemove: (key: string) => void;
    onOpen: (key: string) => void;
}) {
    const dragFrom = useRef<number | null>(null);
    if (keys.length === 0) {
        return (
            <p className="text-sm text-neutral-500">
                Nothing yet. Use ☆ Add to Selected on a piece below.
            </p>
        );
    }
    return (
        <ol
            className={`flex gap-3 overflow-x-auto rounded-lg bg-white p-3 ${changed ? "ring-2 ring-amber-500" : "ring-1 ring-black/5"}`}>
            {keys.map((key, i) => (
                <li
                    key={key}
                    draggable
                    onDragStart={(e) => {
                        dragFrom.current = i;
                        e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragOver={(e) => {
                        if (dragFrom.current !== null) e.preventDefault();
                    }}
                    onDrop={(e) => {
                        if (dragFrom.current === null) return;
                        e.preventDefault();
                        onMove(dragFrom.current, i);
                        dragFrom.current = null;
                    }}
                    onDragEnd={() => (dragFrom.current = null)}
                    className="flex shrink-0 cursor-grab flex-col gap-1 active:cursor-grabbing">
                    <button
                        type="button"
                        onClick={() => onOpen(key)}
                        aria-label={`Find ${fileName(key)} below`}>
                        <img
                            src={thumbs[key]}
                            alt=""
                            draggable={false}
                            className="h-32 w-auto rounded bg-neutral-200"
                        />
                    </button>
                    <div className="flex items-center gap-1 text-xs text-neutral-500">
                        <span className="mr-auto tabular-nums">{i + 1}</span>
                        <button
                            type="button"
                            onClick={() => onMove(i, i - 1)}
                            disabled={i === 0}
                            aria-label={`Move ${fileName(key)} earlier`}
                            className="px-1 disabled:opacity-30">
                            ←
                        </button>
                        <button
                            type="button"
                            onClick={() => onMove(i, i + 1)}
                            disabled={i === keys.length - 1}
                            aria-label={`Move ${fileName(key)} later`}
                            className="px-1 disabled:opacity-30">
                            →
                        </button>
                        <button
                            type="button"
                            onClick={() => onRemove(key)}
                            aria-label={`Remove ${fileName(key)} from Selected Work`}
                            className="px-1">
                            ×
                        </button>
                    </div>
                </li>
            ))}
        </ol>
    );
}

function RecentlyDeleted({ onRestore }: { onRestore: (item: TrashItem) => void }) {
    const [items, setItems] = useState<TrashItem[]>([]);
    useEffect(() => {
        fetch("/__studio/trash")
            .then((res) => res.json())
            .then(setItems)
            .catch(() => setItems([]));
    }, []);

    if (items.length === 0) return null;
    return (
        <section className="flex flex-col gap-3">
            <h2 className="font-semibold">
                Recently deleted{" "}
                <span className="font-normal text-neutral-500">
                    · kept in .art-trash/ in the project until you delete that folder
                </span>
            </h2>
            <ul className="flex flex-wrap gap-3">
                {items.map((item) => (
                    <li
                        key={item.id}
                        className="flex w-44 flex-col gap-1.5 rounded-lg bg-white p-2 ring-1 ring-black/5">
                        <img
                            src={`/__studio/trash-thumb?id=${encodeURIComponent(item.id)}`}
                            alt=""
                            className="h-28 w-full rounded bg-neutral-200 object-contain"
                        />
                        <span className="truncate font-mono text-xs">{item.key}</span>
                        {item.entry?.title && (
                            <span className="truncate text-xs italic">{item.entry.title}</span>
                        )}
                        <span className="text-xs text-neutral-500">
                            Deleted {new Date(item.deletedAt).toLocaleDateString()}
                        </span>
                        <button
                            type="button"
                            onClick={() => onRestore(item)}
                            className={`${button} border border-neutral-300 hover:bg-neutral-100`}>
                            Restore
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    );
}

function Uploader({
    media,
    subjects,
    onUpload,
}: {
    media: Option[];
    subjects: Option[];
    /** Sends the upload, then reloads; rejects if the server refuses it. */
    onUpload: (send: () => Promise<{ keys: string[] }>, count: number) => Promise<void>;
}) {
    const [queue, setQueue] = useState<QueuedUpload[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [dragging, setDragging] = useState(false);
    const [skipped, setSkipped] = useState<string[]>([]);
    const nextId = useRef(0);
    const sectionRef = useRef<HTMLElement>(null);

    const add = async (files: FileList | null) => {
        const medium = localStorage.getItem(MEDIUM_KEY) ?? "";
        const all = Array.from(files ?? []);
        setSkipped(all.filter((file) => !UPLOADABLE.test(file.name)).map((file) => file.name));
        const items = await Promise.all(
            all
                .filter((file) => UPLOADABLE.test(file.name))
                .map(async (file) => {
                    const { date, source } = await guessDate(file);
                    return {
                        id: nextId.current++,
                        file,
                        preview: URL.createObjectURL(file),
                        medium,
                        date,
                        dateSource: source,
                        title: "",
                        subjects: [] as string[],
                    };
                }),
        );
        setQueue((q) => [...q, ...items]);
        sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    const addRef = useRef(add);
    addRef.current = add;

    // Files dropped anywhere on the page land here, instead of the browser opening them.
    useEffect(() => {
        let depth = 0;
        const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
        const enter = (e: DragEvent) => {
            if (!hasFiles(e)) return;
            depth += 1;
            setDragging(true);
        };
        const leave = (e: DragEvent) => {
            if (!hasFiles(e)) return;
            depth = Math.max(0, depth - 1);
            if (depth === 0) setDragging(false);
        };
        const over = (e: DragEvent) => {
            if (hasFiles(e)) e.preventDefault();
        };
        const drop = (e: DragEvent) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            depth = 0;
            setDragging(false);
            addRef.current(e.dataTransfer!.files);
        };
        window.addEventListener("dragenter", enter);
        window.addEventListener("dragleave", leave);
        window.addEventListener("dragover", over);
        window.addEventListener("drop", drop);
        return () => {
            window.removeEventListener("dragenter", enter);
            window.removeEventListener("dragleave", leave);
            window.removeEventListener("dragover", over);
            window.removeEventListener("drop", drop);
        };
    }, []);

    const update = (
        id: number,
        change: Partial<QueuedUpload> | ((item: QueuedUpload) => Partial<QueuedUpload>),
    ) =>
        setQueue((q) =>
            q.map((item) =>
                item.id === id
                    ? { ...item, ...(typeof change === "function" ? change(item) : change) }
                    : item,
            ),
        );
    const remove = (item: QueuedUpload) => {
        URL.revokeObjectURL(item.preview);
        setQueue((q) => q.filter((other) => other.id !== item.id));
    };

    const upload = async () => {
        setBusy(true);
        setError("");
        const form = new FormData();
        form.append(
            "meta",
            JSON.stringify(
                queue.map(({ medium, date, title, subjects }) => ({
                    medium,
                    date,
                    title,
                    subjects,
                })),
            ),
        );
        queue.forEach(({ file }) => form.append("files", file));
        try {
            await onUpload(() => post("/__studio/upload", { body: form }), queue.length);
        } catch (e) {
            setError((e as Error).message);
            setBusy(false);
        }
    };

    const missingMedium = queue.some((item) => !item.medium);
    const missingDate = queue.some((item) => !item.date);

    return (
        <section ref={sectionRef} className="flex scroll-mt-24 flex-col gap-3">
            <h2 className="font-semibold">Add artwork</h2>
            {dragging && (
                <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center border-4 border-dashed border-neutral-900/50 bg-white/70 text-lg font-semibold">
                    Drop to add artwork
                </div>
            )}
            <label className="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-neutral-300 px-4 py-5 text-center text-sm text-neutral-500 hover:border-neutral-400">
                <span className="font-medium text-neutral-800">
                    Drop images anywhere on this page, or click to choose
                </span>
                <span>
                    PNG, JPEG, WebP or TIFF. Each is converted to WebP and named by the date it was
                    made, read from the file.
                </span>
                <input
                    type="file"
                    multiple
                    accept="image/png,image/jpeg,image/webp,image/tiff"
                    className="sr-only"
                    onChange={(e) => {
                        add(e.target.files);
                        e.target.value = "";
                    }}
                />
            </label>

            {skipped.length > 0 && (
                <p className="text-sm text-red-700">
                    Skipped {skipped.join(", ")}: only PNG, JPEG, WebP and TIFF can be added. Export
                    iPhone HEIC photos as JPEG first.
                </p>
            )}

            {queue.length > 0 && (
                <div className="flex flex-col gap-3 rounded-lg bg-white p-3 ring-1 ring-black/5">
                    {queue.map((item) => (
                        <div
                            key={item.id}
                            className="flex flex-col gap-2 border-b border-neutral-100 pb-3">
                            <div className="flex flex-wrap items-center gap-3">
                                <img
                                    src={item.preview}
                                    alt=""
                                    // Browsers other than Safari can't preview TIFF.
                                    onError={(e) => (e.currentTarget.style.visibility = "hidden")}
                                    className="h-14 w-14 rounded bg-neutral-200 object-cover"
                                />
                                <div className="flex min-w-0 flex-1 flex-col">
                                    <span className="truncate text-sm">{item.file.name}</span>
                                    <span className="text-xs text-neutral-500">
                                        Becomes {conversion(item.file)} ·{" "}
                                        {DATE_SOURCE[item.dateSource]}
                                    </span>
                                </div>
                                <select
                                    value={item.medium}
                                    onChange={(e) => {
                                        localStorage.setItem(MEDIUM_KEY, e.target.value);
                                        update(item.id, { medium: e.target.value });
                                    }}
                                    aria-label={`Medium for ${item.file.name}`}
                                    className={`${field} py-1 ${item.medium ? "" : "border-red-400"}`}>
                                    <option value="">Medium…</option>
                                    {media.map((m) => (
                                        <option key={m.key} value={m.key}>
                                            {m.label}
                                        </option>
                                    ))}
                                </select>
                                <input
                                    type="date"
                                    value={item.date}
                                    onChange={(e) =>
                                        update(item.id, { date: e.target.value, dateSource: "you" })
                                    }
                                    aria-label={`Date made for ${item.file.name}`}
                                    className={`${field} py-1 ${item.date ? "" : "border-red-400"}`}
                                />
                                <button
                                    type="button"
                                    onClick={() => remove(item)}
                                    aria-label={`Remove ${item.file.name}`}
                                    className="px-2 text-neutral-500">
                                    ×
                                </button>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 sm:pl-[4.25rem]">
                                <input
                                    type="text"
                                    value={item.title}
                                    placeholder="Title (optional)"
                                    onChange={(e) => update(item.id, { title: e.target.value })}
                                    aria-label={`Title for ${item.file.name}`}
                                    className={`${field} w-56 py-1 italic placeholder:not-italic`}
                                />
                                <CategoryChips
                                    label={`Categories for ${item.file.name}`}
                                    options={subjects}
                                    value={item.subjects}
                                    onToggle={(key) =>
                                        update(item.id, (current) => ({
                                            subjects: toggleIn(current.subjects, key),
                                        }))
                                    }
                                />
                            </div>
                        </div>
                    ))}
                    <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
                        {error ? (
                            <span className="text-sm text-red-700">{error}</span>
                        ) : (
                            (missingMedium || missingDate) && (
                                <span className="text-sm text-neutral-500">
                                    {missingMedium
                                        ? "Pick a medium for each file."
                                        : "Set a date for each file."}
                                </span>
                            )
                        )}
                        <button
                            type="button"
                            onClick={() => {
                                queue.forEach((item) => URL.revokeObjectURL(item.preview));
                                setQueue([]);
                                setError("");
                            }}
                            disabled={busy}
                            className={`${button} text-neutral-700 hover:bg-neutral-200`}>
                            Clear
                        </button>
                        <button
                            type="button"
                            onClick={upload}
                            disabled={missingMedium || missingDate || busy}
                            className={primaryButton}>
                            {busy ? "Uploading…" : `Upload ${queue.length}`}
                        </button>
                    </div>
                </div>
            )}
        </section>
    );
}
