/** What a word in a search can be. The model's outputs follow this order, so only ever append. */
export const LABELS = [
    "O",
    "TITLE",
    "AUTHOR",
    "TEXT",
    "RATING",
    "DATE",
    "GTE",
    "GT",
    "LTE",
    "LT",
    "RANGE",
    "REVIEWED",
    "UNREVIEWED",
    "UNDATED",
    "NOT",
    "OR",
] as const;

export type Label = (typeof LABELS)[number];

export interface LabeledWord {
    /** Lowercased, without accents. */
    word: string;
    /** Where it sits in the original search. */
    start: number;
    end: number;
    label: Label;
    /** How sure the model is, from 0 to 1. */
    score: number;
}
