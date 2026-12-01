export interface Option {
    key: string;
    label: string;
}

export const button =
    "rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-default disabled:opacity-40";
export const primaryButton = `${button} bg-neutral-900 text-white hover:bg-neutral-700`;
export const chip = "rounded-full border px-2.5 py-0.5 text-xs";
export const chipOn = "border-neutral-900 bg-neutral-900 text-white";
export const field =
    "rounded-md border border-neutral-300 px-2 py-1.5 text-sm text-neutral-900 placeholder:text-neutral-400";

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const toggleIn = (list: string[], key: string) =>
    list.includes(key) ? list.filter((k) => k !== key) : [...list, key];

/** A copy with one item moved; the same list when `to` is out of range. */
export function moveItem<T>(list: T[], from: number, to: number) {
    if (from === to || to < 0 || to >= list.length) return list;
    const moved = [...list];
    moved.splice(to, 0, ...moved.splice(from, 1));
    return moved;
}

// The studio endpoints refuse changes without this header.
const STUDIO_HEADERS = { "X-Art-Studio": "1" };

export async function post(path: string, init: RequestInit) {
    const res = await fetch(path, {
        method: "POST",
        ...init,
        headers: { ...STUDIO_HEADERS, ...init.headers },
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(result.error ?? res.statusText);
    return result;
}

export const postJson = (path: string, body: unknown) =>
    post(path, { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export function CategoryChips({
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
