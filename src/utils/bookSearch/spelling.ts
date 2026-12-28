import type { LabeledWord } from "./labels.ts";
import type { BookModel } from "./model.ts";
import { splitWords, type Word } from "./tokenizer.ts";

const FILTER_WORDS = [
    "star stars rate rated rating loved liked disliked hated favorite favorites favourite favourites really enjoyed worst okay amazing excellent decent terrible",
    "least more less higher lower above below under over after before since until between minimum maximum except excluding without",
    "january february march april june july august september october november december spring summer autumn winter",
    "book books review reviews reviewed unreviewed undated year years month months decade",
].flatMap((words) => words.split(" "));

// Real words one letter away from a filter word, which are more likely meant as they are.
const LITERAL = new Set(
    [
        "abode alter aster bellow blow boot boots brook brooks decade decades decant decide decode descent dislike dislikes excerpt feast halted hate hater",
        "hates hatred heated hither higher last leaps leash leant leapt lease lest licked lied like liken likes lined linked loess lore loser",
        "love lover loves lowers marsh match merch mere moore morel mores morse moth moths mouth mouths overs overt raced racing raged raging",
        "raked raking rally ranting raped rates ratings raving realty reviewer reviewers scars sears simmer singe sitar sparing sprang springs",
        "springy sprint sprung spying stair stairs stare stares stark start starts stats stays string summers terribly udder unrated untie updated",
        "wince winder winger winner winters worse yearn",
        "augusta auguste augusto lowe marc marche marco maximus mont monte monty reilly starr sumner tsar",
    ].flatMap((words) => words.split(" ")),
);

const RUN_TOGETHER = new Map([
    ["atleast", "at least"],
    ["atmost", "at most"],
]);

/** Whether one word becomes the other in a few edits: insert, delete, replace, or swap two neighbors. */
export function isNear(a: string, b: string, edits: number): boolean {
    let same = 0;
    while (same < a.length && a[same] === b[same]) same++;
    const [x, y] = [a.slice(same), b.slice(same)];
    if (!x && !y) return true;
    if (!edits || Math.abs(x.length - y.length) > edits) return false;
    return (
        isNear(x.slice(1), y, edits - 1) ||
        isNear(x, y.slice(1), edits - 1) ||
        isNear(x.slice(1), y.slice(1), edits - 1) ||
        (x.length > 1 && x[0] === y[1] && x[1] === y[0] && isNear(x.slice(2), y.slice(2), edits - 1))
    );
}

function correct(word: string) {
    if (!/^[a-z]{4,}$/.test(word) || LITERAL.has(word)) return null;
    if (RUN_TOGETHER.has(word)) return RUN_TOGETHER.get(word)!;
    const close = FILTER_WORDS.filter(
        (target) =>
            target.length > 3 &&
            (target[0] === word[0] || (target[0] === word[1] && target[1] === word[0])) &&
            // Four letters are too few to replace one: only a swap or a missing letter counts.
            (word.length > 4 || target.length > 4 || [...target].sort().join() === [...word].sort().join()) &&
            isNear(word, target, 1),
    ).sort((a, b) => a.length - b.length);
    // "favorit" is near "favorite" and "favorites", which mean the same.
    return close.length && close.every((target) => target.startsWith(close[0])) ? close[0] : null;
}

/**
 * Labels searches with misspelled filter words put right first. The positions of the
 * labeled words are still those in the search as it was typed.
 */
export function createLabeler(model: BookModel, books: { title: string; author: string; review: string }[]) {
    const wordsOf = (texts: string[]) => new Set(texts.flatMap((text) => splitWords(text).map(({ word }) => word)));
    const names = wordsOf(books.flatMap(({ title, author }) => [title, author]));
    const known = wordsOf(books.map(({ review }) => review)).union(names);

    const spell = (word: string, unfinished: boolean) => {
        if (known.has(word) || FILTER_WORDS.includes(word)) return null;
        const corrected = correct(word);
        const startsName = unfinished && [...names].some((name) => name.startsWith(word) && name !== corrected);
        return startsName ? null : corrected;
    };

    return (typed: string): LabeledWord[] => {
        let text = "";
        const sources: { from: number; to: number; typed: Word }[] = [];
        let copied = 0;
        const words = splitWords(typed);
        for (const word of words) {
            const spelled = spell(word.word, word === words.at(-1) && word.end === typed.length);
            if (!spelled) continue;
            text += typed.slice(copied, word.start);
            sources.push({ from: text.length, to: text.length + spelled.length, typed: word });
            text += spelled;
            copied = word.end;
        }
        if (!sources.length) return model.label(typed);
        text += typed.slice(copied);

        const toTyped = (at: number) => {
            const before = sources.findLast(({ to }) => to <= at);
            return before ? at - before.to + before.typed.end : at;
        };
        return model.label(text).map((word) => {
            const source = sources.find(({ from, to }) => word.start >= from && word.end <= to);
            const { start, end } = source?.typed ?? { start: toTyped(word.start), end: toTyped(word.end) };
            return { ...word, start, end };
        });
    };
}
