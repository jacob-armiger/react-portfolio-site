import type { ImageMetadata } from "astro";
import {
    ART_MEDIA,
    ART_PROJECTS,
    ART_SUBJECTS,
    isProjectSubject,
    withTitle,
    type ArtData,
    type ArtMedium,
    type ArtSubject,
} from "../config/art";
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

const prepImages = import.meta.glob<ImageMetadata>("../assets/prep/*/*/*.{png,jpg,jpeg,webp}", {
    eager: true,
    import: "default",
});

/** Prep files by piece: "oilPaintings/2026-10-29" → { "1.webp": image }. */
const prepByPiece = new Map<string, Map<string, ImageMetadata>>();
for (const [path, image] of Object.entries(prepImages)) {
    const [medium, stem, file] = path.split("/").slice(-3);
    const files = prepByPiece.get(`${medium}/${stem}`) ?? new Map();
    files.set(file, image);
    prepByPiece.set(`${medium}/${stem}`, files);
}

export interface ArtPrep {
    file: string;
    label?: string;
    /** The label, or "Prep 2" by position when there isn't one. */
    name: string;
    image: ImageMetadata;
    alt: string;
}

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
    story?: string;
    /** Sketches and studies, shown with the piece in the viewer. */
    prep: ArtPrep[];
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
    return withTitle(title, made ? `${kind} from ${made.long}` : kind);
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
        const prepFiles = prepByPiece.get(`${medium}/${stem}`) ?? new Map<string, ImageMetadata>();
        const listed = (info.prep ?? []).filter((p) => prepFiles.has(p.file));
        const unlisted = [...prepFiles.keys()]
            .filter((file) => !listed.some((p) => p.file === file))
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
            .map((file) => ({ file, label: undefined }));
        const pieceName = info.title ?? generatedAlt(medium, date).replace(/^./, (c) => c.toLowerCase());
        return {
            key,
            image,
            medium,
            title: info.title,
            subjects: (info.subjects ?? []) as ArtSubject[],
            date,
            alt: info.alt ?? generatedAlt(medium, date, info.title),
            story: info.story,
            prep: [...listed, ...unlisted].map(({ file, label }, i) => {
                const name = label ?? `Prep ${i + 1}`;
                return { file, label, name, image: prepFiles.get(file)!, alt: `${name} for ${pieceName}` };
            }),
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
        const prepFiles = prepByPiece.get(key.replace(/\.[^.]+$/, ""));
        for (const { file } of info.prep ?? []) {
            if (!prepFiles?.has(file)) problems.push(`"${key}" lists prep "${file}" that isn't in src/assets/prep`);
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

/** RSS items for the art, newest first; undated pieces have no place in a dated feed, so they're left out. */
export function artFeedItems() {
    return getArtPieces()
        .filter((piece) => piece.date)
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
        })
        .sort((a, b) => b.pubDate.getTime() - a.pubDate.getTime() || b.link.localeCompare(a.link));
}

const OTHER = "other";

export interface ArtFilterOption {
    key: string;
    slug: string;
    label: string;
}


export const ART_FILTERS: { media: ArtFilterOption[]; subjects: ArtFilterOption[]; projects: ArtFilterOption } = {
    media: Object.entries(ART_MEDIA).map(([key, m]) => ({ key, slug: toSlug(key), label: m.short })),
    subjects: [
        ...Object.entries(ART_SUBJECTS).map(([key, s]) => ({ key, slug: toSlug(key), label: s.label })),
        { key: OTHER, slug: OTHER, label: "Other" },
    ],
    projects: { key: ART_PROJECTS.key, slug: ART_PROJECTS.slug, label: ART_PROJECTS.label },
};

export interface ArtCaptionPart {
    label: string;
    /** Rendered as <cite>, for a work's title. */
    cite?: boolean;
    /** A sentence on its own line under the rest, like the piece's story. */
    note?: boolean;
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
        // Commissions are the one category worth naming on a piece.
        ...(piece.subjects.includes("commissions")
            ? [
                  {
                      label: ART_SUBJECTS.commissions.singular,
                      actionLabel: `Show all ${ART_SUBJECTS.commissions.label.toLowerCase()}`,
                      value: { subject: "commissions" },
                  },
              ]
            : []),
        ...(made ? [{ label: made.short }] : []),
        ...(piece.story ? [{ label: piece.story, note: true }] : []),
    ];
    return {
        slug: piece.slug,
        medium: piece.medium as string,
        subjects: piece.subjects.length > 0 ? [...piece.subjects] : [OTHER],
        date: piece.date,
        selected: piece.selected,
        alt: piece.alt,
        caption,
        /** In Illustration & Commissions. */
        project: piece.subjects.some(isProjectSubject),
    };
}

export interface ArtViewerPrep {
    src: string;
    previewSrc: string;
    alt: string;
    label: string;
}

export type ArtGridEntry = ReturnType<typeof artGridData> & {
    /** 560px wide. */
    src: string;
    /** 1120px wide. */
    mediumSrc: string;
    /** 1680px wide, only for pieces wider than they are tall. */
    wideSrc?: string;
    width: number;
    height: number;
    originalSrc: string;
    prep: ArtViewerPrep[];
};
