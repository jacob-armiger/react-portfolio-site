import { useEffect, useRef, useState } from "react";
import { guessDate, type DateSource } from "./fileDate";
import { button, CategoryChips, field, post, primaryButton, toggleIn, type Option } from "./ui";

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

const MEDIUM_KEY = "art-studio:medium";
const UPLOADABLE = /\.(png|jpe?g|webp|tiff?)$/i;

const DATE_SOURCE: Record<QueuedUpload["dateSource"], string> = {
    name: "date from the file name",
    photo: "date the photo was taken",
    saved: "date the file was last saved; check it",
    you: "date you set",
};

/** What the server turns each kind of file into. */
const conversion = (file: File) =>
    /\.(png|tiff?)$/i.test(file.name)
        ? "lossless WebP"
        : /\.webp$/i.test(file.name)
          ? "WebP"
          : "WebP, quality 90";

export default function Uploader({
    media,
    subjects,
    onUpload,
    onQueueChange,
}: {
    media: Option[];
    subjects: Option[];
    /** Sends the upload, then reloads; rejects if the server refuses it. */
    onUpload: (send: () => Promise<{ keys: string[] }>, count: number) => Promise<void>;
    /** Called with how many picked files are waiting to be sent. */
    onQueueChange: (count: number) => void;
}) {
    const [queue, setQueue] = useState<QueuedUpload[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [dragging, setDragging] = useState(false);
    const [skipped, setSkipped] = useState<string[]>([]);
    const nextId = useRef(0);
    const sectionRef = useRef<HTMLElement>(null);

    const queueChangeRef = useRef(onQueueChange);
    queueChangeRef.current = onQueueChange;
    useEffect(() => queueChangeRef.current(queue.length), [queue.length]);

    // Picked files live only in this page. An upload ends in a reload of its own, so no warning then.
    useEffect(() => {
        if (queue.length === 0 || busy) return;
        const warn = (e: BeforeUnloadEvent) => e.preventDefault();
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
    }, [queue.length, busy]);

    const add = async (files: FileList | null) => {
        // The reload after an upload would lose anything added during it.
        if (busy) return;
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
                    disabled={busy}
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
