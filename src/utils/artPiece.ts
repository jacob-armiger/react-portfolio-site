import type { ImageMetadata } from "astro";
import { ART_MEDIA, ART_SUBJECTS, type ArtData, type ArtMedium, type ArtSubject } from "../config/art";
import artJson from "../config/art.json";

const ART_DATA: ArtData = artJson;

// One pattern per ART_MEDIA folder; import.meta.glob only accepts literal patterns.
const images = import.meta.glob<ImageMetadata>(
    [
        "../assets/drawings/*.{png,jpg,jpeg,webp}",
        "../assets/oilPaintings/*.{png,jpg,jpeg,webp}",
        "../assets/digitalStudies/*.{png,jpg,jpeg,webp}",
    ],
    { eager: true, import: "default" },
);

export interface ArtPiece {
    /** "<medium folder>/<filename>" */
    key: string;
    image: ImageMetadata;
    medium: ArtMedium;
    /** For finished pieces that have one. */
    title?: string;
    subjects: ArtSubject[];
    /** From the filename: "2026-01-24-1", or "" when it isn't a date. */
    date: string;
    alt: string;
    /** Names the piece in links: /art?piece=oil-paintings-2026-05-19 */
    slug: string;
    /** Position in Selected Work. */
    selected: number | null;
    published?: string;
}

const toSlug = (key: string) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

const DATE_FILENAME = /^(\d{4})-(\d{2})-(\d{2})(?:-(\d+))?$/;

/** "2026-01-24-1" → January 24, 2026 (1) and Jan 24, 2026. */
function parseDate(date: string) {
    const match = date.match(DATE_FILENAME);
    if (!match) return null;
    const [, year, month, day, suffix] = match;
    const value = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    const format = (style: "long" | "short") =>
        value.toLocaleDateString("en-US", { year: "numeric", month: style, day: "numeric", timeZone: "UTC" });
    return { value, long: suffix ? `${format("long")} (${suffix})` : format("long"), short: format("short") };
}

/** Alt text for a piece with none written: "Drawing from May 3, 2026", or "Title, drawing from May 3, 2026". */
export function generatedAlt(medium: ArtMedium, date: string, title?: string) {
    const kind = ART_MEDIA[medium].singular;
    const made = parseDate(date);
    const base = made ? `${kind} from ${made.long}` : kind;
    return title ? `${title}, ${base[0].toLowerCase()}${base.slice(1)}` : base;
}

/** Every artwork file, joined with art.json; see artDataProblems for what it doesn't check. */
export function listArtPieces(): ArtPiece[] {
    return Object.entries(images).map(([path, image]) => {
        const key = path.split("/").slice(-2).join("/");
        const [folder, file] = key.split("/");
        const medium = folder as ArtMedium;
        const stem = file.replace(/\.[^.]+$/, "");
        const date = parseDate(stem) ? stem : "";
        const info = ART_DATA.pieces[key] ?? {};
        const selected = ART_DATA.selected.indexOf(key);
        return {
            key,
            image,
            medium,
            title: info.title,
            subjects: (info.subjects ?? []) as ArtSubject[],
            date,
            alt: info.alt ?? generatedAlt(medium, date, info.title),
            slug: `${toSlug(medium)}-${stem}`,
            selected: selected === -1 ? null : selected,
            published: info.published,
        };
    });
}

/** Entries in art.json that name a missing file or an unknown subject. */
export function artDataProblems(pieces = listArtPieces()) {
    const files = new Set(pieces.map((piece) => piece.key));
    const problems: string[] = [];
    for (const key of [...Object.keys(ART_DATA.pieces), ...ART_DATA.selected]) {
        if (!files.has(key)) problems.push(`"${key}" isn't in src/assets`);
    }
    for (const [key, info] of Object.entries(ART_DATA.pieces)) {
        for (const subject of info.subjects ?? []) {
            if (!(subject in ART_SUBJECTS)) problems.push(`"${key}" has unknown subject "${subject}"`);
        }
    }
    return problems;
}

/** Every artwork; throws if art.json has problems, so a bad entry stops the build. */
export function getArtPieces(): ArtPiece[] {
    const pieces = listArtPieces();
    const problems = artDataProblems(pieces);
    if (problems.length > 0) {
        throw new Error(`src/config/art.json: ${problems.join("; ")}. Fix it at /studio or by hand.`);
    }
    return pieces;
}

export function findArtPiece(key: string) {
    const piece = getArtPieces().find((p) => p.key === key);
    if (!piece) throw new Error(`No artwork at src/assets/${key}`);
    return piece;
}

export const getSelectedWork = () =>
    getArtPieces()
        .filter((piece) => piece.selected !== null)
        .sort((a, b) => a.selected! - b.selected!);

/** RSS items for the art; undated pieces have no place in a dated feed, so they're left out. */
export function artFeedItems() {
    return getArtPieces()
        .filter((piece) => piece.date)
        .sort((a, b) => b.key.localeCompare(a.key))
        .map((piece) => {
            const medium = ART_MEDIA[piece.medium];
            const made = parseDate(piece.date)!;
            return {
                title: piece.title
                    ? `${piece.title} (${medium.singular.toLowerCase()}, ${made.long})`
                    : `${medium.singular}: ${made.long}`,
                pubDate: piece.published ? new Date(piece.published) : made.value,
                description: `New artwork in ${medium.label}.`,
                link: `/art?piece=${piece.slug}`,
            };
        });
}

const OTHER = "other";

export interface ArtFilterOption {
    key: string;
    slug: string;
    label: string;
}

export const ART_FILTERS: { media: ArtFilterOption[]; subjects: ArtFilterOption[] } = {
    media: Object.entries(ART_MEDIA).map(([key, m]) => ({ key, slug: toSlug(key), label: m.short })),
    subjects: [
        ...Object.entries(ART_SUBJECTS).map(([key, s]) => ({ key, slug: toSlug(key), label: s.label })),
        { key: OTHER, slug: OTHER, label: "Other" },
    ],
};

export interface ArtCaptionPart {
    label: string;
    /** Rendered as <cite>, for a work's title. */
    cite?: boolean;
    actionLabel?: string;
    value?: { medium?: string; subject?: string };
}

/** What the art grid needs about a piece besides its image URLs. */
export function artGridData(piece: ArtPiece) {
    const medium = ART_MEDIA[piece.medium];
    const made = parseDate(piece.date);
    const caption: ArtCaptionPart[] = [
        ...(piece.title ? [{ label: piece.title, cite: true }] : []),
        { label: medium.tag, actionLabel: `Show all ${medium.label.toLowerCase()}`, value: { medium: piece.medium } },
        ...piece.subjects.map((key) => ({
            label: ART_SUBJECTS[key].singular,
            actionLabel: `Show all ${ART_SUBJECTS[key].label.toLowerCase()}`,
            value: { subject: key },
        })),
        ...(made ? [{ label: made.short }] : []),
    ];
    const subjects: string[] = piece.subjects.length > 0 ? [...piece.subjects] : [OTHER];
    return {
        slug: piece.slug,
        medium: piece.medium as string,
        subjects,
        date: piece.date,
        selected: piece.selected,
        alt: piece.alt,
        caption,
    };
}

export type ArtGridEntry = ReturnType<typeof artGridData> & {
    src: string;
    srcSet: string;
    width: number;
    height: number;
    originalSrc: string;
};
