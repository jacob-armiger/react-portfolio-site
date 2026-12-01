/*
 * The words the site uses for artwork. Per-piece tags, alt text and the Selected
 * Work order live in art.json; edit them at /studio while `pnpm dev` is running.
 *
 * Images live in src/assets/<medium>/ and are named by the date they were made
 * (YYYY-MM-DD, plus -2, -3… for several on one day).
 */

/**
 * Filter row order. Each key is an asset folder; piece links use it as "oil-paintings-2026-05-19".
 * `short` labels the filter, `tag` the viewer caption; `singular` reads in sentences (alt text, feed titles).
 */
export const ART_MEDIA = {
    drawings: { label: "Drawings", short: "Drawings", tag: "Drawing", singular: "Drawing" },
    oilPaintings: { label: "Oil Paintings", short: "Oil", tag: "Oil painting", singular: "Oil painting" },
    digitalStudies: { label: "Digital Studies", short: "Digital", tag: "Digital", singular: "Digital study" },
} as const;

/** Filter row order. Untagged pieces show under "Other". */
export const ART_SUBJECTS = {
    // Anything with people in it, plus figurative sculpture and busts.
    figures: { label: "Figures", singular: "Figure" },
    // Drawn or painted in person, indoors or out.
    fromLife: { label: "From Life", singular: "From life" },
    commissions: { label: "Commissions", singular: "Commission" },
    illustrations: { label: "Illustrations", singular: "Illustration" },
    advertisements: { label: "Ads", singular: "Advertisement" },
} as const;

export type ArtMedium = keyof typeof ART_MEDIA;
export type ArtSubject = keyof typeof ART_SUBJECTS;

/** A view on the art page gathering every piece in any of these categories. */
export const ART_PROJECTS = {
    key: "projects",
    label: "Illustration & Commissions",
    slug: "illustration-and-commissions",
    subjects: ["illustrations", "commissions", "advertisements"] as string[],
};

export const isProjectSubject = (subject: string) => ART_PROJECTS.subjects.includes(subject);

/** "Title, drawing from May 3, 2026", or just the description when there's no title. */
export const withTitle = (title: string | undefined, description: string) =>
    title?.trim() ? `${title.trim()}, ${description[0].toLowerCase()}${description.slice(1)}` : description;

/** The artwork on the art page's share card. */
export const ART_SHARE_PIECE = "oilPaintings/2026-05-19.jpeg";

/** Shape of art.json. */
export interface ArtData {
    /** Selected Work, in the order the home page and the art page show it. */
    selected: string[];
    /** Keyed "<medium>/<filename>". Pieces with no entry get no tags and generated alt text. */
    pieces: Record<
        string,
        {
            title?: string;
            subjects?: string[];
            alt?: string;
            /** A line or two about the piece, shown under its caption in the viewer. */
            story?: string;
            /**
             * Sketches and studies in src/assets/prep/<medium>/<file name without extension>/,
             * in viewer order; files not listed here follow in name order.
             */
            prep?: { file: string; label?: string }[];
            published?: string;
        }
    >;
}

export type ArtEntry = ArtData["pieces"][string];
