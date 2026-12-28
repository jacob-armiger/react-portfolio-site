import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
} from "react";
import { isProjectSubject, withTitle } from "../../config/art";
import {
    button,
    CategoryChips,
    chip,
    field,
    moveItem,
    plural,
    post,
    postJson,
    primaryButton,
    toggleIn,
    type Option,
} from "./ui";
import Uploader from "./Uploader";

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

interface TrashItem {
    id: string;
    key: string;
    entry: { title?: string } | null;
    deletedAt: string;
}

const DRAFT_KEY = "art-studio:draft";
const FLASH_KEY = "art-studio:flash";

const fileName = (key: string) => key.split("/")[1];
const cardId = (key: string) => `piece-${key.replace(/[^\w-]/g, "-")}`;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Runs a change, then reloads to show what's on disk. The note is stored first because
 * the dev server reloads this page on its own when files change, often before the reply.
 */
async function changeThenReload(flash: Flash, request: () => Promise<unknown>) {
    const note = () =>
        sessionStorage.setItem(FLASH_KEY, JSON.stringify({ ...flash, at: Date.now() }));
    note();
    try {
        await request();
    } catch (error) {
        sessionStorage.removeItem(FLASH_KEY);
        throw error;
    }
    // Stamped again: a long upload can outlast FLASH_LIFETIME.
    note();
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

async function fetchTrash(): Promise<TrashItem[]> {
    const res = await fetch("/__studio/trash");
    if (!res.ok) throw new Error("Couldn't load Recently deleted.");
    return res.json();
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
    /** Files picked in the uploader but not sent yet; a reload would lose them. */
    const [waiting, setWaiting] = useState(0);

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

    /** Every change ends in a reload, so it has to wait until picked files are sent or cleared. */
    const blockedByUploads = () => {
        if (waiting === 0) return false;
        fail(new Error(`Upload or clear the ${plural(waiting, "waiting file")} first.`));
        return true;
    };

    const save = async () => {
        if (!dirty || status.saving || blockedByUploads()) return;
        setStatus({ saving: true });
        const changed = Object.fromEntries(
            [...editedKeys].map((key) => [
                key,
                { ...draft.pieces[key], published: byKey.get(key)?.published },
            ]),
        );
        // Cleared before posting, since the dev server's reload often comes before the reply.
        const stored = localStorage.getItem(DRAFT_KEY);
        localStorage.removeItem(DRAFT_KEY);
        try {
            await changeThenReload({ text: `Saved ${plural(changes, "change")}.` }, () =>
                postJson("/__studio/save", {
                    pieces: changed,
                    ...(orderChanged ? { selected: draft.selected } : {}),
                }),
            );
        } catch (error) {
            if (stored !== null) localStorage.setItem(DRAFT_KEY, stored);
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

    /** Asks the question if there is one, makes the change and reloads, or shows why it failed. */
    const change = async (flash: Flash, request: () => Promise<unknown>, question?: string) => {
        if (blockedByUploads() || (question && !confirm(question))) return;
        await changeThenReload(flash, request).catch(fail);
    };

    const deletePiece = (piece: StudioPiece) => {
        const name = fileName(piece.key);
        return change(
            { text: `Deleted ${name}.`, undoKey: piece.key },
            () => postJson("/__studio/delete", { key: piece.key }),
            `Delete ${name}? You can undo it, or restore it later from Recently deleted.`,
        );
    };

    /**
     * Runs a change that adds a piece with the filters cleared, so they can't hide it.
     * Cleared first because the dev server's reload often comes before the reply.
     */
    const withFiltersCleared = async (addPiece: () => Promise<void>) => {
        const before = filters;
        setFilters(NO_FILTERS);
        try {
            await addPiece();
        } catch (error) {
            setFilters(before);
            throw error;
        }
    };

    const restore = async (item: Pick<TrashItem, "id" | "key">) => {
        if (blockedByUploads()) return;
        await withFiltersCleared(() =>
            changeThenReload(
                { text: `Restored ${fileName(item.key)}.`, newKeys: [item.key] },
                () => postJson("/__studio/restore", { id: item.id }),
            ),
        ).catch(fail);
    };

    const undoDelete = async (key: string) => {
        try {
            const item = (await fetchTrash()).find((i) => i.key === key);
            if (!item) throw new Error(`${fileName(key)} is no longer in Recently deleted.`);
            await restore(item);
        } catch (error) {
            fail(new Error(`Couldn't undo: ${(error as Error).message}`));
        }
    };

    const addPrep = (piece: StudioPiece, files: File[]) => {
        const form = new FormData();
        form.append("key", piece.key);
        files.forEach((file) => form.append("files", file));
        return change(
            { text: `Added ${plural(files.length, "prep image")} to ${fileName(piece.key)}.` },
            () => post("/__studio/prep", { body: form }),
        );
    };

    const removePrep = (piece: StudioPiece, file: string) =>
        change(
            { text: `Removed a prep image from ${fileName(piece.key)}.` },
            () => postJson("/__studio/prep-remove", { key: piece.key, file }),
            `Remove this prep image from ${fileName(piece.key)}?`,
        );

    const cleanUp = () =>
        change({ text: "Cleaned up art.json." }, () => postJson("/__studio/save", { pieces: {} }));

    const upload = (send: () => Promise<{ keys: string[] }>, count: number) =>
        withFiltersCleared(() =>
            changeThenReload(
                { text: `Added ${plural(count, "piece")}.`, knownKeys: pieces.map((p) => p.key) },
                send,
            ),
        );

    const toggleSelected = (key: string) =>
        setDraft((d) => ({
            ...d,
            selected: d.selected.includes(key)
                ? d.selected.filter((k) => k !== key)
                : [...d.selected, key],
        }));

    const moveSelected = (from: number, to: number) =>
        setDraft((d) => ({ ...d, selected: moveItem(d.selected, from, to) }));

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

            <Uploader
                media={media}
                subjects={subjects}
                onUpload={upload}
                onQueueChange={(count) => {
                    setWaiting(count);
                    // Clears "upload or clear the files first" once they are.
                    if (count === 0) setStatus((s) => (s.error ? {} : s));
                }}
            />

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

            {preview && (
                <Preview
                    piece={preview}
                    entry={draft.pieces[preview.key]}
                    onClose={() => setPreview(null)}
                />
            )}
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
                        alt={entry.alt || withTitle(entry.title, piece.generatedAlt)}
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
                {(entry.subjects.some(isProjectSubject) || entry.story) && (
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
                {(entry.subjects.some(isProjectSubject) || entry.prep.length > 0) && (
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
                        placeholder={withTitle(entry.title, piece.generatedAlt)}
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
    const move = (from: number, to: number) => onChange(moveItem(items, from, to));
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

function Preview({
    piece,
    entry,
    onClose,
}: {
    piece: StudioPiece;
    entry: Entry;
    onClose: () => void;
}) {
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
                alt={entry.alt || withTitle(entry.title, piece.generatedAlt)}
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

/** How far the pointer moves before a press becomes a drag instead of a click. */
const DRAG_THRESHOLD = 5;
/** How far above or below the strip a drop still counts. */
const DROP_REACH = 80;
/** Dragging this close to either end scrolls the strip. */
const SCROLL_ZONE = 70;
const MAX_SCROLL_STEP = 16;

/**
 * Reorders a horizontal list by dragging. Uses pointer events because native drag and
 * drop only lands on an exact target and varies by browser (Firefox won't start one from
 * inside a button). Touch still scrolls the strip; the arrow buttons reorder there.
 */
function useStripDrag(onMove: (from: number, to: number) => void) {
    const listRef = useRef<HTMLOListElement>(null);
    const [dragFrom, setDragFrom] = useState<number | null>(null);
    /** Where a drop would land: before the item at this index, or after the last. */
    const [gap, setGap] = useState<number | null>(null);
    const justDragged = useRef(false);
    const stopRef = useRef<(() => void) | null>(null);
    useEffect(() => () => stopRef.current?.(), []);

    const startDrag = (e: ReactPointerEvent, from: number) => {
        if (e.button !== 0 || e.pointerType === "touch") return;
        stopRef.current?.();
        const startX = e.clientX;
        const startY = e.clientY;
        let x = startX;
        let y = startY;
        let frame = 0;
        let dragging = false;

        /** The nearest gap, or null when a drop would change nothing. */
        const findGap = () => {
            const list = listRef.current;
            if (!list) return null;
            const box = list.getBoundingClientRect();
            if (y < box.top - DROP_REACH || y > box.bottom + DROP_REACH) return null;
            const nearest = Array.from(list.children).filter((item) => {
                const { left, width } = item.getBoundingClientRect();
                return left + width / 2 < x;
            }).length;
            return nearest === from || nearest === from + 1 ? null : nearest;
        };
        const tick = () => {
            const list = listRef.current;
            if (list) {
                const { left, right } = list.getBoundingClientRect();
                const into = Math.max(left + SCROLL_ZONE - x, x - (right - SCROLL_ZONE), 0);
                const step = Math.min(into / SCROLL_ZONE, 1) * MAX_SCROLL_STEP;
                if (step > 0) list.scrollLeft += x < (left + right) / 2 ? -step : step;
            }
            setGap(findGap());
            frame = requestAnimationFrame(tick);
        };

        const move = (e: PointerEvent) => {
            x = e.clientX;
            y = e.clientY;
            if (dragging || Math.hypot(x - startX, y - startY) < DRAG_THRESHOLD) return;
            dragging = true;
            setDragFrom(from);
            tick();
        };
        const stop = () => {
            cancelAnimationFrame(frame);
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", drop);
            window.removeEventListener("pointercancel", stop);
            window.removeEventListener("blur", stop);
            window.removeEventListener("keydown", cancel);
            stopRef.current = null;
            setDragFrom(null);
            setGap(null);
        };
        const drop = (e: PointerEvent) => {
            x = e.clientX;
            y = e.clientY;
            const to = dragging ? findGap() : null;
            if (dragging) {
                // The release also clicks when it lands on the piece it started from.
                justDragged.current = true;
                setTimeout(() => (justDragged.current = false));
            }
            stop();
            // Taking the piece out shifts everything after it back by one.
            if (to !== null) onMove(from, to > from ? to - 1 : to);
        };
        const cancel = (e: KeyboardEvent) => {
            if (e.key === "Escape") stop();
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", drop);
        window.addEventListener("pointercancel", stop);
        window.addEventListener("blur", stop);
        window.addEventListener("keydown", cancel);
        stopRef.current = stop;
    };

    const swallowClick = (e: { stopPropagation: () => void }) => {
        if (justDragged.current) e.stopPropagation();
    };

    return { listRef, dragFrom, gap, startDrag, swallowClick };
}

const DropLine = ({ side }: { side: string }) => (
    <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-0 w-1 rounded-full bg-sky-500 ${side}`}
    />
);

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
    const { listRef, dragFrom, gap, startDrag, swallowClick } = useStripDrag(onMove);
    if (keys.length === 0) {
        return (
            <p className="text-sm text-neutral-500">
                Nothing yet. Use ☆ Add to Selected on a piece below.
            </p>
        );
    }
    return (
        <ol
            ref={listRef}
            onClickCapture={swallowClick}
            className={`flex gap-3 overflow-x-auto rounded-lg bg-white p-3 select-none ${dragFrom === null ? "" : "cursor-grabbing"} ${changed ? "ring-2 ring-amber-500" : "ring-1 ring-black/5"}`}>
            {keys.map((key, i) => (
                <li
                    key={key}
                    onPointerDown={(e) => startDrag(e, i)}
                    className={`relative flex shrink-0 flex-col gap-1 ${dragFrom === null ? "cursor-grab" : ""} ${dragFrom === i ? "opacity-40" : ""}`}>
                    {gap === i && <DropLine side="-left-2" />}
                    {gap === keys.length && i === keys.length - 1 && <DropLine side="-right-2" />}
                    <button
                        type="button"
                        onClick={() => onOpen(key)}
                        aria-label={`Find ${fileName(key)} below`}
                        className="cursor-[inherit]">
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
        fetchTrash()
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
