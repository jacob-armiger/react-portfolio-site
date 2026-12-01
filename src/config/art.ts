/*
 * The words the site uses for artwork. Per-piece tags, alt text and the Selected
 * Work order live in art.json; edit them at /studio while `pnpm dev` is running.
 *
 * Images live in src/assets/<medium>/ and are named by the date they were made
 * (YYYY-MM-DD, plus -2, -3… for several on one day).
 */

/**
 * Filter row order. Each key is an asset folder; piece links use it as "oil-paintings-2026-05-19".
 * `tag` is the viewer caption's label; `singular` reads in sentences (alt text, feed titles).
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

/** The artwork on the art page's share card. */
export const ART_SHARE_PIECE = "oilPaintings/2026-05-19.jpeg";

/** Shape of art.json. */
export interface ArtData {
    /** Selected Work, in the order the home page and the art page show it. */
    selected: string[];
    /** Keyed "<medium>/<filename>". Pieces with no entry get no tags and generated alt text. */
    pieces: Record<string, { title?: string; subjects?: string[]; alt?: string; published?: string }>;
}
