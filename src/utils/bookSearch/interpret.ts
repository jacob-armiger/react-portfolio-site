import { closestWords } from "../closestWords.ts";
import type { Label, LabeledWord } from "./labels.ts";

export type Filter =
    /** Both ends included. */
    | { kind: "rating"; from: number; to: number }
    /** Both ends included, counted by monthIndex. */
    | { kind: "read"; from: number; to: number }
    /** The same months of any year, from 0 to 11. */
    | { kind: "months"; months: number[] }
    | { kind: "undated" }
    | { kind: "unrated" }
    /** `asks` is for "dune review", which asks for a review rather than for reviewed books. */
    | { kind: "review"; present: boolean; asks?: boolean }
    | { kind: "title" | "author" | "text"; words: string[] };

/** Every entry has to hold: one of its filters matches or, with `not`, none does. */
export type BookFilters = { any: Filter[]; not: boolean }[];

/** A month as a single number, so that dates compare and add up across years. */
export const monthIndex = (year: number, month: number) => year * 12 + month;

type Comparison = "GTE" | "GT" | "LTE" | "LT";
/** Months within a year; a winter starts in December and runs into the next one. */
type Part = { start: number; length: number };
type RatingValue = { kind: "rating"; from: number; to: number };
type DateValue = { kind: "read"; from: number; to: number; part?: Part };
type PartValue = { kind: "read"; part: Part; from?: undefined };
type Value = RatingValue | DateValue | PartValue;

/** Whether a filter looks for words, rather than at a rating, date or review. */
export const hasWords = (filter: Filter) => "words" in filter;

type Item =
    | { type: "value"; value: Value }
    | { type: "compare"; comparison: Comparison; text: string }
    | { type: "filter"; filter: Filter; not?: boolean }
    | { type: "range" | "or" | "and" | "not" | "comma" | "gap" };

const MONTHS = "january february march april may june july august september october november december".split(" ");
const SEASONS: Record<string, Part> = {
    spring: { start: 2, length: 3 },
    summer: { start: 5, length: 3 },
    fall: { start: 8, length: 3 },
    autumn: { start: 8, length: 3 },
    winter: { start: 11, length: 3 },
};
const NUMBERS = "zero one two three four five six seven eight nine ten".split(" ");
const SCALE: [from: number, to: number, words: string][] = [
    [5, 5, "loved love loves favorite favorites favourite favourites fav favs fave faves best greatest perfect top highest amazing great excellent"],
    [4, 5, "good"],
    [3, 3, "liked like likes enjoyed enjoy decent solid"],
    [2, 2, "okay ok meh alright fine mediocre average"],
    [1, 2, "boring bad terrible awful"],
    [1, 1, "disliked dislike hated hate worst lowest"],
];
const SCALE_WORDS = new Map(SCALE.flatMap(([from, to, words]) => words.split(" ").map((word) => [word, [from, to] as const])));
// Said about books in general these are ratings, even when the model takes them for something else.
const QUALITY = new Set("amazing great excellent good decent solid boring bad terrible awful".split(" "));

// Words that carry no value of their own inside a rating or a date.
const FILLER = new Set(
    "star stars rated rate rating ratings score scored really out of the a an my i did in on from read year years month months date dated".split(" "),
);

const PART = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|spring|summer|fall|autumn|winter)";
const YEAR = "((?:19|20)\\d\\d)";
const DAY = "\\d{1,2}(?:st|nd|rd|th)?";
const COUNT = `(\\d{1,2}|an?|${NUMBERS.join("|")})`;
const NUMBER = `(\\d+(?:\\.\\d+)?|${NUMBERS.join("|")})`;

const toNumber = (text: string) => (/^an?$/.test(text) ? 1 : NUMBERS.includes(text) ? NUMBERS.indexOf(text) : Number(text));
const toPart = (name: string) =>
    SEASONS[name] ?? { start: MONTHS.findIndex((month) => month.startsWith(name.slice(0, 3))), length: 1 };
const yearOf = (month: number) => Math.floor(month / 12);

const inYear = (part: Part, year: number): DateValue => {
    const from = monthIndex(year, part.start);
    return { kind: "read", from, to: from + part.length - 1, part };
};
const years = (first: number, last = first): DateValue => ({
    kind: "read",
    from: monthIndex(first, 0),
    to: monthIndex(last, 11),
});
const shortYear = (digits: string, now: number) => {
    const year = 2000 + Number(digits);
    return year > yearOf(now) + 1 ? year - 100 : year;
};

/** The most recent time a month or season came round that had already started, or was over, by then. */
const latest = (part: Part, now: number, edge: "started" | "over") =>
    [0, 1, 2]
        .map((back) => inYear(part, yearOf(now) - back))
        .find(({ from, to }) => (edge === "started" ? from <= now : to < now))!;

const rolling = (count: number, unit: string, now: number): DateValue => ({
    kind: "read",
    from: now - count * (unit === "year" ? 12 : 1),
    to: now,
});

type Reader = [pattern: string, read: (match: string[], now: number) => Value | null];

const DATE_READERS: Reader[] = [
    [`(?:last|past|previous) ${COUNT} (year|month)s?`, ([, n, unit], now) => rolling(toNumber(n), unit, now)],
    ["past (year|month)", ([, unit], now) => rolling(1, unit, now)],
    [
        `${COUNT} (year|month)s? ago`,
        ([, n, unit], now) => {
            const month = now - toNumber(n) * (unit === "year" ? 12 : 1);
            return unit === "year" ? years(yearOf(month)) : { kind: "read", from: month, to: month };
        },
    ],
    [
        "(last|previous|this|current) (year|month|decade)",
        ([, which, unit], now) => {
            const back = /last|previous/.test(which) ? 1 : 0;
            if (unit === "month") return { kind: "read", from: now - back, to: now - back };
            if (unit === "year") return years(yearOf(now) - back);
            const decade = Math.floor(yearOf(now) / 10 - back) * 10;
            return years(decade, decade + 9);
        },
    ],
    [`(?:last|previous|past) ${PART}`, ([, part], now) => latest(toPart(part), now, "over")],
    [
        `(?:this|current) ${PART}`,
        ([, name], now) => {
            const lastYears = inYear(toPart(name), yearOf(now) - 1);
            return lastYears.to >= now ? lastYears : inYear(toPart(name), yearOf(now));
        },
    ],
    [`(?:${DAY} )?${PART} (?:${DAY} )?(?:of |in )?${YEAR}`, ([, part, year]) => inYear(toPart(part), Number(year))],
    [`${YEAR} ${PART}`, ([, year, part]) => inYear(toPart(part), Number(year))],
    [`${PART} '?(\\d\\d)`, ([, part, digits], now) => inYear(toPart(part), shortYear(digits, now))],
    [`${YEAR}[-/](0?[1-9]|1[0-2])(?:[-/]\\d{1,2})?`, ([, year, month]) => inYear({ start: Number(month) - 1, length: 1 }, Number(year))],
    [`(0?[1-9]|1[0-2])[-/](?:\\d{1,2}[-/])?${YEAR}`, ([, month, year]) => inYear({ start: Number(month) - 1, length: 1 }, Number(year))],
    [
        "'?(\\d\\d)?(\\d0)'?s",
        ([, century, digits], now) => {
            const first = century ? Number(century + digits) : shortYear(digits, now);
            return years(first, first + 9);
        },
    ],
    [YEAR, ([, year]) => years(Number(year))],
    ["'?(\\d\\d)", ([, digits], now) => years(shortYear(digits, now))],
    [PART, ([, part]) => ({ kind: "read", part: toPart(part) })],
    ["now|today|present|currently", (_, now) => ({ kind: "read", from: now, to: now })],
];

const rating = (from: number, to = from): RatingValue => ({ kind: "rating", from, to });
const NEVER = "(?:did ?n['o ]?t|did not|don'?t|do not|never|not)(?: really)?";

const NUMBER_READERS: Reader[] = [
    [`${NUMBER}(?: ?/ ?| out of )${NUMBER}`, ([, n, of]) => (toNumber(of) ? rating((toNumber(n) * 5) / toNumber(of)) : null)],
    [`${NUMBER}s?[ -]*(?:stars?|[*★⭐]+)?`, ([, n]) => rating(toNumber(n))],
    ["[*★⭐](?:[ ☆]*[*★⭐])*", ([stars]) => rating(stars.replace(/[^*★⭐]/g, "").length)],
];

const SCALE_READERS: Reader[] = [
    [`${NEVER} (?:like|enjoy|care for)\\w*`, () => rating(1)],
    [`${NEVER} lov\\w*`, () => rating(1, 4)],
    ["least (?:lik|lov|enjoy|fav)\\w*", () => rating(1)],
    ["really (?:like|enjoy)\\w*", () => rating(4)],
    ["pretty good", () => rating(3)],
    [
        "[a-z]+",
        ([word]) => {
            if (FILLER.has(word)) return null;
            const [known] = SCALE_WORDS.has(word) ? [word] : closestWords(word, SCALE_WORDS.keys());
            return known ? rating(...SCALE_WORDS.get(known)!) : null;
        },
    ],
];

/** Reads values from left to right, passing over words that no reader knows. */
function readValues(text: string, readers: Reader[], now: number) {
    const patterns = readers.map(([pattern, read]) => ({ pattern: new RegExp(`(?:${pattern})(?![a-z0-9])`, "y"), read }));
    const values: Value[] = [];
    let at = 0;
    while (at < text.length) {
        let end = 0;
        for (const { pattern, read } of patterns) {
            pattern.lastIndex = at;
            const match = pattern.exec(text);
            const value = match && read(match, now);
            if (!value) continue;
            values.push(value);
            end = pattern.lastIndex;
            break;
        }
        at = end || at + (/^(?:[a-z0-9]+|.)/.exec(text.slice(at))?.[0].length ?? 1);
    }
    return values;
}

function readRating(text: string, now: number) {
    const numbers = readValues(text, NUMBER_READERS, now);
    // "best 4 star books" is about the 4.
    return numbers.length ? numbers : readValues(text, SCALE_READERS, now);
}

function readDate(text: string, now: number) {
    const names = [...MONTHS, ...Object.keys(SEASONS)];
    const spelled = text
        .replace(/[,.]+/g, " ")
        .replace(/\s+/g, " ")
        .replace(/[a-z]{5,}/g, (word) => (FILLER.has(word) ? word : (closestWords(word, names)[0] ?? word)));
    return readValues(spelled, DATE_READERS, now);
}

/** Puts words back together as they were typed, so "o" "'" "brien" is one word again. */
function joinWords(words: LabeledWord[]) {
    return words.map(({ word, start }, i) => (i && start !== words[i - 1].end ? ` ${word}` : word)).join("");
}

const plainWords = (words: LabeledWord[]) =>
    joinWords(words)
        .split(/\s+/)
        .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
        .filter(Boolean);

const isYear = (word = "") => /^(?:19|20)\d\d$/.test(word);
const isNumber = (word = "") => /^\d+$/.test(word) || NUMBERS.includes(word);

const isComparison = (label: Label): label is Comparison => ["GTE", "GT", "LTE", "LT"].includes(label);

const NEGATIVE = /\b(?:un\w+|no|not|non|none|never|without|miss\w*|lack\w*)\b|n't\b/;
const NOT_DONE = "(?:not|never|neither|(?:have|has|did|are|is|was|were)n'?t)(?: you| i| yet| been| ever)*";
const NOT_HAVING = "(?:with )?(?:no|neither|without|missing|(?:do|does|did)n'?t have)(?: an?| any)?";
const SCORES = "(?:ratings?|scores?)";
const NO_RATING = new RegExp(`^(?:un ?-? ?rated|${NOT_DONE} rated?|${NOT_HAVING} ${SCORES})(?![a-z0-9])`);
// One negative covers both words: "not reviewed or rated", "no rating or review".
const NO_REVIEW_OR_RATING = new RegExp(
    `^(?:${NOT_DONE} (?:reviewed n?or rated|rated n?or reviewed)|` +
        `${NOT_HAVING} (?:reviews? n?or(?: an?| any)? ${SCORES}|${SCORES} n?or(?: an?| any)? reviews?))(?![a-z0-9])`,
);
const AND = /^(?:and|&)$/;
const MORE = /^(?:more|higher|better|up|later|newer)$/;
const LESS = /^(?:less|lower|fewer|earlier|older)$/;

/** The comparison a word belongs to in "or more", "and up" or "or lower", whatever its own label. */
function openEnd(words: LabeledWord[], at: number): Comparison | null {
    const start = /^(?:or|and)$/.test(words[at].word) ? at : at - 1;
    const [joiner, direction, next] = words.slice(Math.max(start, 0), start + 3);
    if (start < 0 || !direction || !/^(?:or|and)$/.test(joiner.word) || next?.word === "than") return null;
    if (![joiner, direction].some(({ label }) => isComparison(label) || label === "RATING" || label === "DATE")) return null;
    return MORE.test(direction.word) ? "GTE" : LESS.test(direction.word) ? "LTE" : null;
}

/** Settles labels that the word itself, or its neighbors, show to be wrong. */
function repairLabels(words: LabeledWord[]): LabeledWord[] {
    const named = words.some(({ word, label }) => label === "TITLE" && !QUALITY.has(word));
    return words.map((current, i) => {
        const { word, label } = current;
        const [before, after] = [words[i - 1], words[i + 1]];
        const relabel = (to: Label) => ({ ...current, label: to });

        // An "O" is left alone, since "that would be great" rates nothing.
        if (QUALITY.has(word) && !named && ["DATE", "TEXT", "TITLE"].includes(label)) return relabel("RATING");
        const comparison = openEnd(words, i);
        if (comparison) return relabel(comparison);
        if (isComparison(label) && isYear(word)) return relabel("DATE");
        if (isComparison(label) && /^[1-5]$/.test(word)) return relabel("RATING");
        if (label === "O" && word === "out" && before?.label === "RATING" && words[i + 2]?.label === "RATING") return relabel("RATING");
        if (label === "O" && word === "of" && before?.word === "out" && words[i - 2]?.label === "RATING" && after?.label === "RATING") {
            return relabel("RATING");
        }
        if (label === "NOT" && after?.label === "RATING" && after.word === "like") return relabel("RATING");
        // The "but" in "but not rated" isn't a second negative.
        if (label === "NOT" && word === "but" && after?.label === "NOT") return relabel("O");
        if (label === "NOT" && (after?.label === "UNREVIEWED" || after?.label === "UNDATED")) {
            // "not" beside a lone "reviewed" is half of "not reviewed", not a second negative.
            if (!/^(?:un|non?$|not$|never$|without$|missing$)/.test(after.word)) return relabel(after.label);
        }
        // "2019 and 2021" are two years; only "between" makes them a range.
        if (label === "RANGE" && AND.test(word) && !words.slice(0, i).some((earlier) => earlier.word === "between")) return relabel("O");
        if (label === "AUTHOR" && AND.test(word)) return relabel("O");
        if (label === "AUTHOR" && word === ",") return relabel("O");
        if (label === "AUTHOR" && word === "or") return relabel("OR");
        if (label !== "RATING" && label !== "DATE") return current;
        if (word === "or") return relabel("OR");
        if (AND.test(word)) return relabel("O");
        if (word === "+" || word === "plus") return relabel("GTE");
        if (label === "RATING" && isYear(word)) return relabel("DATE");
        const joins = label === "RATING" ? isNumber(before?.word) && isNumber(after?.word) : isYear(before?.word);
        if (joins && /^(?:-|–|—|to)$/.test(word) && (label === "RATING" || isYear(after?.word) || Number(after?.word) > 12)) {
            return relabel("RANGE");
        }
        return current;
    });
}

function readRun(run: LabeledWord[], now: number): Item[] {
    const { label } = run[0];
    if (isComparison(label)) return splitComparisons(run);
    switch (label) {
        case "O":
            if (run.some(({ word }) => AND.test(word))) return [{ type: "and" }];
            return [{ type: run.length === 1 && run[0].word === "," ? "comma" : "gap" }];
        case "OR":
            return [{ type: "or" }];
        case "NOT":
            return [{ type: "not" }];
        case "RANGE":
            return [{ type: "range" }];
        case "REVIEWED":
        case "UNREVIEWED": {
            const text = joinWords(run);
            const asks = !/\b(?:with|ha[sd]|have|reviewed)\b/.test(text);
            return [{ type: "filter", filter: { kind: "review", present: !NEGATIVE.test(text), asks } }];
        }
        case "UNDATED":
            // "dune read date" asks for a date rather than for books without one.
            return NEGATIVE.test(joinWords(run)) ? [{ type: "filter", filter: { kind: "undated" } }] : [{ type: "gap" }];
        case "RATING":
        case "DATE": {
            const values = (label === "RATING" ? readRating : readDate)(joinWords(run), now);
            if (values.length) return values.map((value) => ({ type: "value", value }));
            const words = plainWords(run).filter((word) => !FILLER.has(word));
            return words.length ? [{ type: "filter", filter: { kind: "text", words } }] : [{ type: "gap" }];
        }
        default: {
            const words = plainWords(run);
            const kind = label.toLowerCase() as "title" | "author" | "text";
            return words.length ? [{ type: "filter", filter: { kind, words } }] : [{ type: "gap" }];
        }
    }
}

// Said after the value they apply to: "4 or higher", "4+", "2020 onwards".
const AFTER_VALUE =
    /^(?:(?:or|and) (?:more|higher|better|greater|above|over|up|upwards?|later|after|newer|since|less|lower|fewer|worse|below|under|down|earlier|before|older)|\+|plus|up|upwards?|onwards?|more|higher|better|later|newer|less|lower|fewer|earlier|older)(?! than| to)(?![a-z])/;
const EITHER_SIDE = /^(?:at (?:the )?(?:very )?(?:least|most)|(?:at )?(?:a )?(?:min|max)(?:imum)?)(?![a-z])/;
const ABOUT_TIME = /\b(?:since|after|before|until|till?|later|earlier|newer|older|onwards?|through|thru)\b/;

/** "or more since" holds two comparisons: one for the value before it and one for the value after. */
function splitComparisons(run: LabeledWord[]): Item[] {
    const text = joinWords(run);
    const first = (AFTER_VALUE.exec(text) ?? EITHER_SIDE.exec(text))?.[0] ?? text;
    const size = first.length < text.length ? run.findIndex((_, i) => joinWords(run.slice(0, i + 1)).length >= first.length) + 1 : run.length;
    const { label } = run[0];
    const inclusive = /^(?:or|and) /.test(first) ? label.replace(/^(GT|LT)$/, "$1E") : label;
    const item: Item = { type: "compare", comparison: inclusive as Comparison, text: first };
    return size < run.length ? [item, ...splitComparisons(run.slice(size))] : [item];
}

function toItems(words: LabeledWord[], now: number) {
    const runs: LabeledWord[][] = [];
    for (const word of words) {
        const last = runs.at(-1);
        const same = last && (last[0].label === word.label || (isComparison(last[0].label) && isComparison(word.label)));
        // A comma between two filters is kept apart from other filler: it can stand for an "or".
        if (same && (word.label !== "O" || ![word.word, last[0].word].includes(","))) last.push(word);
        else runs.push([word]);
    }
    return runs.flatMap((run) => readRun(run, now));
}

/** Takes out "unrated" and "no review or rating", which the model has no label for, and reads the rest around them. */
function readItems(words: LabeledWord[], now: number): Item[] {
    for (let at = 0; at < words.length; at++) {
        const text = joinWords(words.slice(at));
        const both = NO_REVIEW_OR_RATING.exec(text)?.[0];
        const phrase = both ?? NO_RATING.exec(text)?.[0];
        if (!phrase) continue;
        const size = words.findIndex((_, i) => i >= at && joinWords(words.slice(at, i + 1)).length >= phrase.length) + 1 - at;
        const rest = words.slice(at + size);
        const next = rest[0]?.label;
        const value = rest.find(({ label }) => label === "RATING" || label === "DATE")?.label;
        // "not rated 5" and "no rating above 3" are about the number; "not rated since 2020" isn't.
        if (next === "RATING" || (next && isComparison(next) && value !== "DATE")) continue;
        return [
            ...toItems(words.slice(0, at), now),
            ...(both ? [{ type: "filter", filter: { kind: "review", present: false } } as const] : []),
            { type: "filter", filter: { kind: "unrated" } },
            ...readItems(rest, now),
        ];
    }
    return toItems(words, now);
}

/** The nearest item that isn't filler, looking one way from a position. */
function neighbor(items: Item[], from: number, step: 1 | -1, filler: Item["type"][] = ["gap", "and"]) {
    let at = from + step;
    while (items[at] && filler.includes(items[at].type)) at += step;
    return at;
}

/** Gives a month or season without a year the year of the date it is paired with. */
function withYearOf(value: DateValue | PartValue, other: DateValue | PartValue): DateValue | PartValue {
    if (value.from !== undefined || other.from === undefined) return value;
    return inYear(value.part, yearOf(other.from));
}

function span(first: Value, last: Value): Filter {
    if (first.kind === "rating" || last.kind === "rating") {
        const ends = [first, last].flatMap((value) => (value.kind === "rating" ? [value.from, value.to] : []));
        return { kind: "rating", from: Math.min(...ends), to: Math.max(...ends) };
    }
    let from = withYearOf(first, last);
    let to = withYearOf(last, first);
    if (from.from === undefined || to.from === undefined) {
        const length = ((last.part!.start - first.part!.start + 12) % 12) + last.part!.length;
        return { kind: "months", months: monthsOf({ start: first.part!.start, length }) };
    }
    if (from.from > to.from && first.from === undefined) from = { ...from, from: from.from - 12, to: from.to - 12 };
    if (from.from > to.from && last.from === undefined) to = { ...to, from: to.from + 12, to: to.to + 12 };
    return { kind: "read", from: Math.min(from.from, to.from), to: Math.max(from.to, to.to) };
}

const monthsOf = ({ start, length }: Part) => Array.from({ length }, (_, i) => (start + i) % 12);

/** Turns two values with a joining word into one range. */
function joinRanges(items: Item[]): Item[] {
    const joined: Item[] = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const middle = neighbor(items, i, 1);
        const joiner = items[middle];
        const compared = items[neighbor(items, i, -1)]?.type === "compare";
        const reaches =
            joiner?.type === "range" ||
            // "2019 until 2021"
            (joiner?.type === "compare" && !compared && /^(?:until|till?|through|thru|up to)$/.test(joiner.text));
        // A "between" makes up for an "and" that was taken for filler.
        const opened = items[neighbor(items, i, -1)]?.type === "range" && middle > i + 1;
        const other = reaches ? items[neighbor(items, middle, 1)] : opened ? joiner : undefined;
        if (item.type === "value" && other?.type === "value" && other.value.kind === item.value.kind) {
            joined.push({ type: "filter", filter: span(item.value, other.value) });
            i = items.indexOf(other);
        } else joined.push(item);
    }
    return joined.map((item) => (item.type === "range" ? { type: "gap" } : item));
}

const OPPOSITE: Record<Comparison, Comparison> = { GTE: "LT", GT: "LTE", LTE: "GT", LT: "GTE" };

function compare(value: Value, comparison: Comparison, now: number): Filter {
    if (value.kind === "rating") {
        if (comparison === "GTE") return { ...value, to: Infinity };
        if (comparison === "LTE") return { ...value, from: -Infinity };
        return comparison === "GT"
            ? { kind: "rating", from: Math.floor(value.to) + 1, to: Infinity }
            : { kind: "rating", from: -Infinity, to: Math.ceil(value.from) - 1 };
    }
    const { from, to } = value.from === undefined ? latest(value.part, now, "started") : value;
    if (comparison === "GTE") return { kind: "read", from, to: Infinity };
    if (comparison === "LTE") return { kind: "read", from: -Infinity, to };
    return comparison === "GT" ? { kind: "read", from: to + 1, to: Infinity } : { kind: "read", from: -Infinity, to: from - 1 };
}

function exactly(value: Value): Filter {
    if (value.kind === "rating") return { ...value, from: Math.floor(value.from), to: Math.ceil(value.to) };
    if (value.from === undefined) return { kind: "months", months: monthsOf(value.part) };
    return { kind: "read", from: value.from, to: value.to };
}

/** Which value a comparison applies to, or -1 when there is none. */
function comparedValue(items: Item[], at: number, text: string) {
    const [before, after] = [neighbor(items, at, -1), neighbor(items, at, 1)];
    const fits = (index: number) => {
        const item = items[index];
        return item?.type === "value" && (item.value.kind === "read" || !ABOUT_TIME.test(text));
    };
    const isRating = (index: number) => {
        const item = items[index];
        return item?.type === "value" && item.value.kind === "rating";
    };
    if (AFTER_VALUE.test(text)) return fits(before) ? before : -1;
    if (EITHER_SIDE.test(text) && fits(before) && (!fits(after) || (isRating(before) && !isRating(after)))) return before;
    return fits(after) ? after : -1;
}

function applyComparisons(items: Item[], now: number): Item[] {
    const result = [...items];
    items.forEach((item, at) => {
        if (item.type !== "compare") return;
        const target = comparedValue(result, at, item.text);
        const compared = result[target];
        result[at] = { type: "gap" };
        if (compared?.type !== "value") return;
        const negated = result.slice(0, Math.min(at, target)).findLast(({ type }) => type !== "gap")?.type === "not";
        // The opposite comparison, not a negated one, so books missing the value stay out.
        const comparison = negated ? OPPOSITE[item.comparison] : item.comparison;
        result[target] = { type: "filter", filter: compare(compared.value, comparison, now), not: negated ? false : undefined };
    });
    return result;
}

/** "summer or fall 2024" is about one year. */
function shareYears(items: Item[]): Item[] {
    return items.map((item, at) => {
        if (item.type !== "value" || item.value.kind !== "read" || item.value.from !== undefined) return item;
        for (const step of [1, -1] as const) {
            const joiner = neighbor(items, at, step, ["gap"]);
            const other = items[neighbor(items, joiner, step)];
            if (!["or", "and"].includes(items[joiner]?.type) || other?.type !== "value" || other.value.kind !== "read") continue;
            if (other.value.from !== undefined && other.value.part) return { type: "value", value: withYearOf(item.value, other.value) };
        }
        return item;
    });
}

// Titles, authors and plain words count as one kind, since any of them can be mistaken for another.
const family = ({ kind }: Filter) =>
    kind === "review" ? kind : kind === "rating" || kind === "unrated" ? "rating" : kind === "read" || kind === "months" || kind === "undated" ? "date" : "words";

/** Whether no single book could pass both, as with two authors or two years. */
function exclusive(a: Filter, b: Filter) {
    if (a.kind === "author" && b.kind === "author") return true;
    if ((a.kind === "unrated" && b.kind === "rating") || (a.kind === "rating" && b.kind === "unrated")) return true;
    if (a.kind === "months" && b.kind === "months") return !a.months.some((month) => b.months.includes(month));
    if ((a.kind === "rating" && b.kind === "rating") || (a.kind === "read" && b.kind === "read")) return a.to < b.from || b.to < a.from;
    return false;
}

function combine(items: Item[]): BookFilters {
    type Link = "or" | "and" | "comma" | "";
    const found: { filter: Filter; not: boolean; link: Link }[] = [];
    let not = false;
    let link: Link = "";
    for (const item of items) {
        if (item.type === "not") not = true;
        else if (item.type === "or") link = "or";
        else if (item.type === "and" && link !== "or") link = "and";
        else if (item.type === "comma") link ||= "comma";
        else if (item.type === "filter" || item.type === "value") {
            const filter = item.type === "value" ? exactly(item.value) : item.filter;
            found.push({ filter, not: (item.type === "filter" ? item.not : undefined) ?? not, link });
            not = false;
            link = "";
        }
    }

    const joins = (at: number): boolean => {
        const [previous, current] = [found[at - 1], found[at]];
        if (!previous || !current || current.not || family(previous.filter) !== family(current.filter)) return false;
        // "4 and 5 stars" means either, since one book cannot be both.
        if (current.link === "and") return exclusive(previous.filter, current.filter);
        // The comma in "king, tolkien or orwell" stands for an "or".
        return current.link === "or" || (current.link === "comma" && joins(at + 1));
    };
    const filters: BookFilters = [];
    found.forEach(({ filter, not }, at) => {
        if (joins(at)) filters.at(-1)?.any.push(filter);
        else filters.push({ any: [filter], not });
    });
    return filters;
}

/** Turns a labeled search into filters. An empty list means nothing in it could be used. */
export function interpret(words: LabeledWord[], today: Date = new Date()): BookFilters {
    const now = monthIndex(today.getFullYear(), today.getMonth());
    const items = joinRanges(readItems(repairLabels(words), now));
    const filters = combine(applyComparisons(shareYears(items), now));
    if (filters.length) return filters;
    const rest = plainWords(words.filter(({ label }) => label !== "O"));
    return rest.length ? [{ any: [{ kind: "text", words: rest }], not: false }] : [];
}
