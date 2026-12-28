import { closestWords } from "../closestWords.ts";
import { monthIndex, type BookFilters, type Filter } from "./interpret.ts";
import { isNear } from "./spelling.ts";

export interface BookRecord {
    title: string;
    author: string;
    review: string;
    rating: number | null;
    /** "YYYY-MM", "YYYY" when the month isn't known, or empty when undated. */
    read: string;
}

export interface BookMatches<T> {
    books: T[];
    /** Text searched for, as typed and in the spellings that were found. */
    terms: { typed: string; words: string[] }[];
    /** What matched in titles and authors. */
    names: string[];
}

interface Indexed<T> {
    book: T;
    /** First and last month it may have been read in; the same one when the month is known. */
    read: { from: number; to: number } | null;
    title: string;
    author: string;
    review: string;
}

interface Resolved<T> {
    matches: (entry: Indexed<T>) => boolean;
    terms?: BookMatches<T>["terms"];
    names?: string[];
    /** Found in titles, rather than anywhere in the text. */
    titled?: boolean;
    /** How closely a name matched: whole words, parts of words, or only a likely misspelling. */
    fit?: "whole" | "part" | "guess";
}

// Left out of a name only when the search finds nothing with them.
const FILLER = new Set("a an and author book books by date from in me novel novels of rating ratings read review reviews score series star stars the".split(" "));

// The typo matcher would otherwise take "lotr" for 'Salem's Lot.
const SHORT_NAMES = new Map([
    ["lotr", "lord of the rings"],
    ["hp", "harry potter"],
]);
const spellOut = (words: string[]) => words.flatMap((word) => SHORT_NAMES.get(word)?.split(" ") ?? word);

const fold = (text: string) =>
    text
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[‘’]/g, "'")
        .replace(/[“”]/g, '"')
        .replace(/\s+/g, " ");

const compact = (word: string) => word.replace(/[^\p{L}\p{N}]/gu, "");

/** Single words and neighboring pairs, so a name typed as one word, like "leguin", finds "le guin". */
const spellingsIn = (texts: string[]) =>
    new Set(
        texts.flatMap((text) => [
            ...(text.match(/[a-z0-9][a-z0-9'-]*/g) ?? []),
            ...Array.from(text.matchAll(/\b(?=([a-z0-9'-]+ [a-z0-9'-]+))/g), (match) => match[1]),
        ]),
    );

const hasWhole = (field: string, word: string) =>
    word.includes(" ")
        ? field.includes(word)
        : field.split(" ").some((part) => compact(part) === compact(word) || part.split(/[^\p{L}\p{N}]+/u).includes(word));

const hasPart = (field: string, word: string) => field.includes(word) || field.split(" ").some((part) => compact(part).includes(compact(word)));

function resolveText<T>(words: string[], entries: Indexed<T>[]): Resolved<T> {
    const contains = ({ title, author, review }: Indexed<T>, word: string) =>
        [title, author, review].some((field) => field.includes(word));
    const terms = words.map((typed) => {
        if (/\d/.test(typed) || entries.some((entry) => contains(entry, typed))) return { typed, words: [typed] };
        const names = closestWords(typed, spellingsIn(entries.flatMap(({ title, author }) => [title, author])));
        return { typed, words: names.length ? names : closestWords(typed, spellingsIn(entries.map(({ review }) => review))) };
    });
    return { terms, matches: (entry) => terms.every((term) => term.words.some((word) => contains(entry, word))) };
}

/** Finds a title or an author in its own field, or null when no book has it. */
function resolveName<T>(kind: "title" | "author", words: string[], entries: Indexed<T>[]): Resolved<T> | null {
    const spellings = spellingsIn(entries.map((entry) => entry[kind]));
    // Whole words first, so "west" is Rebecca West and not Tara Westover.
    for (const has of [hasWhole, hasPart]) {
        let fit: Resolved<T>["fit"] = has === hasWhole ? "whole" : "part";
        const options = words.map((typed) => {
            const found = [typed, typed.replace(/'s$/, "")].find((word) => entries.some((entry) => has(entry[kind], word)));
            if (!found) fit = "guess";
            return found ? [found] : /\d/.test(typed) ? [] : closestWords(typed, spellings);
        });
        const matches = (entry: Indexed<T>) => options.every((option) => option.some((word) => has(entry[kind], word)));
        if (!entries.some(matches)) continue;
        const phrase = options.map(([word]) => word).join(" ");
        return { matches, titled: kind === "title", fit, names: entries.some((entry) => entry[kind].includes(phrase)) ? [phrase] : options.flat() };
    }
    if (kind === "author") {
        const surnames = words.slice(1);
        const matches = ({ author }: Indexed<T>) =>
            surnames.length > 0 &&
            surnames.every((word) => hasWhole(author, word)) &&
            words[0].length > 3 &&
            isNear(words[0], author.split(" ")[0], 2);
        const found = entries.filter(matches);
        if (found.length) return { matches, fit: "guess", names: [...new Set(found.flatMap(({ author }) => author.split(" ")))] };
    }
    const content = words.filter((word) => !FILLER.has(word));
    return content.length && content.length < words.length ? resolveName(kind, content, entries) : null;
}

function resolve<T extends BookRecord>(filter: Filter, entries: Indexed<T>[]): Resolved<T> {
    switch (filter.kind) {
        case "rating":
            return { matches: ({ book: { rating } }) => rating !== null && rating >= filter.from && rating <= filter.to };
        case "read":
            return { matches: ({ read }) => read !== null && read.from >= filter.from && read.to <= filter.to };
        case "months":
            return { matches: ({ read }) => read !== null && read.from === read.to && filter.months.includes(read.from % 12) };
        case "undated":
            return { matches: ({ read }) => read === null };
        case "unrated":
            return { matches: ({ book: { rating } }) => rating === null };
        case "review":
            return { matches: ({ review }) => (review.trim() !== "") === filter.present };
        case "text":
            return resolveText(spellOut(filter.words), entries);
        default: {
            const words = filter.kind === "title" ? spellOut(filter.words) : filter.words;
            const name = resolveName(filter.kind, words, entries);
            if (name && name.fit !== "guess") return name;
            // "ring" taken for an author is the word in a title, not a misspelled "king".
            const other = resolveName(filter.kind === "title" ? "author" : "title", words, entries);
            return (other?.fit === "whole" ? other : name) ?? resolveText(words, entries);
        }
    }
}

function toMonths(read: string) {
    const [year, month] = read.split("-").map(Number);
    if (!year) return null;
    return { from: monthIndex(year, (month ?? 1) - 1), to: monthIndex(year, (month ?? 12) - 1) };
}

/** The books that pass every filter, in their given order, with what to highlight in them. */
export function searchBooks<T extends BookRecord>(filters: BookFilters, books: T[]): BookMatches<T> {
    const entries = books.map((book) => ({
        book,
        read: toMonths(book.read),
        title: fold(book.title),
        author: fold(book.author),
        review: fold(book.review),
    }));
    const resolved = filters.map(({ any, not }) => ({ any, not, options: any.map((filter) => resolve(filter, entries)) }));
    const passing = (clauses: typeof resolved) =>
        entries.filter((entry) => clauses.every(({ not, options }) => options.some(({ matches }) => matches(entry)) !== not));
    let found = passing(resolved);
    if (!found.length && resolved.some(({ not, options }) => !not && options.every(({ titled }) => titled))) {
        const rest = resolved.filter(({ any, not }) => not || !any.every((filter) => filter.kind === "review" && filter.present));
        const titled = passing(rest);
        const asks = filters.some(({ any }) => any.some((filter) => filter.kind === "review" && filter.asks));
        // "dune review" is about that one book, whether or not it has a review.
        if (titled.length === 1 || asks) found = titled;
    }
    const wanted = resolved.filter(({ not }) => !not).flatMap(({ options }) => options);
    return {
        books: found.map(({ book }) => book),
        terms: wanted.flatMap(({ terms }) => terms ?? []),
        names: wanted.flatMap(({ names }) => names ?? []),
    };
}

export const matchBooks = <T extends BookRecord>(filters: BookFilters, books: T[]) => searchBooks(filters, books).books;
