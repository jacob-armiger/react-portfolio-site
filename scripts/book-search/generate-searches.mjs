// Writes labeled searches for training: node scripts/book-search/generate-searches.mjs <output folder>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const TRAIN_SIZE = 30000;
const VALID_SIZE = 2000;
const SEED = 20240914;
const HELD_OUT_SHARE = 0.15;
const LABELS = [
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
];

const here = import.meta.dirname;
const outputFolder = process.argv[2];
if (!outputFolder) {
    console.error("Usage: node scripts/book-search/generate-searches.mjs <output folder>");
    process.exit(1);
}

// ---------- Random helpers ----------

let randomState = SEED;
function random() {
    randomState = (randomState + 0x6d2b79f5) | 0;
    let t = Math.imul(randomState ^ (randomState >>> 15), 1 | randomState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const chance = (p) => random() < p;
const pick = (list) => list[Math.floor(random() * list.length)];
const between = (low, high) => low + Math.floor(random() * (high - low + 1));

function weighted(options) {
    const total = options.reduce((sum, [weight]) => sum + weight, 0);
    let roll = random() * total;
    for (const [weight, value] of options) {
        roll -= weight;
        if (roll < 0) return value;
    }
    return options.at(-1)[1];
}

function shuffle(list) {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

// ---------- Phrase lists ----------

const dataFile = (name) => readFileSync(join(here, "data", name), "utf8");
const lines = (name) =>
    dataFile(name)
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"));

const words = JSON.parse(dataFile("words.json"));
const books = JSON.parse(readFileSync(resolve(here, "../../src/assets/books.json"), "utf8"));

const parsePair = (line) => line.split(" | ");
const knownBooks = lines("known-books.txt").map(parsePair);
const trickyBooks = lines("tricky-titles.txt").map(parsePair);
const otherSeries = lines("series.txt").map(parsePair);
const nicknameGroups = lines("nicknames.txt").map((line) => parsePair(line)[1].split("; "));
const semicolonList = (line) =>
    line
        .split(";")
        .map((item) => item.trim())
        .filter(Boolean);
const commonTitles = lines("common-word-titles.txt").flatMap(semicolonList);

const chat = {};
let chatSection = "";
for (const line of lines("chat.txt")) {
    if (line.startsWith("@")) chat[(chatSection = line.slice(1))] = [];
    else chat[chatSection].push(...semicolonList(line));
}

const parseMistakes = (file) =>
    lines(file).map((line) => {
        const [word, mistakes] = line.split(": ");
        return { word, mistakes: mistakes.split(", ") };
    });
const joinedWords = parseMistakes("joined-words.txt");
const misspellings = new Map(
    parseMistakes("misspellings.txt").map(({ word, mistakes }) => [word, mistakes]),
);

const clean = (text) => text.replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();

const realBooks = books.map((book) => {
    const full = clean(book.Title);
    const [, name, series] = full.match(/^(.*?)\s*(?:\((.*)\))?$/);
    return { full, name, series: series ? clean(series) : "", author: clean(book.Author) };
});
const realAuthors = [...new Set(realBooks.map((book) => book.author))];
const otherAuthors = [
    ...new Set([...words.authors, ...[...knownBooks, ...trickyBooks].map(([, author]) => author)]),
].filter((author) => !realAuthors.includes(author));

const DOUBLE_SURNAMES =
    /\b(?:Le Guin|Le Corbusier|García Márquez|Vargas Llosa|Ruiz Zafón|Conan Doyle|Foster Wallace|St\. John Mandel|(?:von|Van|De|de|le|van|wa) \S+|Mc Dermott|bell hooks)$/;
const lastName = (name) => {
    const plain = name.replace(/,? Jr\.$/, "");
    return plain.match(DOUBLE_SURNAMES)?.[0] ?? plain.split(" ").at(-1);
};

// ---------- Held out for validation ----------

let validating = false;

function textHash(value) {
    let hash = 2166136261;
    for (const char of value) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
    return ((hash ^ (hash >>> 15)) >>> 0) / 4294967296;
}
const isHeldOut = (key) => textHash(`held out ${key}`) < HELD_OUT_SHARE;

const nameKey = (name) =>
    name
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/^(the|a|an) /, "")
        .replace(/[^\p{L}\d]+/gu, "");

/** Splits a list so that equal keys always land on the same side. Names of books on the site stay in training. */
function split(list, keyOf = nameKey, isKept = () => false) {
    const pool = { train: [], valid: [] };
    for (const item of list) {
        const key = keyOf(item);
        pool[!isKept(key) && isHeldOut(key) ? "valid" : "train"].push(item);
    }
    return pool;
}
const pickFrom = (pool) => pick(validating ? pool.valid : pool.train);

const nicknames = new Set(nicknameGroups.flat().map(nameKey));
const realTitleKeys = new Set(
    realBooks.flatMap(({ name, series }) => [nameKey(name), nameKey(series)]),
);
const realSurnames = new Set([...realAuthors.map(lastName), ...words.typedNames].map(nameKey));
const isRealTitle = (key) => realTitleKeys.has(key) || nicknames.has(key);
const surnameKey = (name) => nameKey(lastName(name));
const isRealSurname = (key) => realSurnames.has(key);
const titleOf = ([title]) => nameKey(title);

const textWords = new Set(words.text.map(nameKey));
const pools = {
    known: split(knownBooks, titleOf, isRealTitle),
    tricky: split(trickyBooks, titleOf, isRealTitle),
    common: split(
        commonTitles.filter((title) => !textWords.has(nameKey(title))),
        nameKey,
        isRealTitle,
    ),
    series: split(otherSeries, titleOf, isRealTitle),
    authors: split(otherAuthors, surnameKey, isRealSurname),
    lastNames: split(words.lastNames, nameKey, isRealSurname),
    text: split(words.text),
    openers: split(chat.openers),
    reasons: split(chat.reasons),
    requests: split([...words.leads, ...words.leads, ...chat.requests]),
    middles: split(chat.middles),
    closers: split([...words.tails, ...chat.closers]),
};

// ---------- Names ----------

const SMALL_WORDS = new Set(
    (
        "a an the of and or in on at to for with by from is are was be as it its it's that this who i my me his her he she " +
        "they their you your not no but about up out into than didn't could all made do does"
    ).split(" "),
);
const isSmall = (word) => SMALL_WORDS.has(word.toLowerCase());
const stripPunctuation = (title) =>
    title
        .replace(/[,:;!?()#"]|\.(?=\s|$)/g, " ")
        .replace(/\s-\s/g, " ")
        .replace(/\s+/g, " ")
        .trim();

function partOfTitle(title) {
    const parts = title.split(" ");
    if (parts.length < 4) return title;
    let start = chance(0.6) ? 0 : between(1, parts.length - 2);
    let end = start === 0 ? between(2, parts.length - 1) : parts.length;
    while (end < parts.length && isSmall(parts[end - 1])) end++;
    while (start > 0 && start < parts.length - 1 && isSmall(parts[start])) start++;
    const part = parts.slice(start, end);
    return part.filter((word) => !isSmall(word)).length < 1 || part.join("").length < 5
        ? title
        : part.join(" ");
}

function typedTitle(title) {
    let typed = title;
    if (typed.includes(": ") && chance(0.65)) typed = typed.split(": ")[0];
    if (chance(0.15)) typed = partOfTitle(typed);
    if (/^(the|a|an) \S+ \S/i.test(typed) && chance(0.2)) typed = typed.replace(/^\S+ /, "");
    if (chance(0.45)) typed = stripPunctuation(typed);
    if (chance(0.3)) typed = typed.replace(/-/g, " ");
    // A bare recent year reads as a date, so such titles stay whole.
    return !typed || /^20[0-2]\d$/.test(typed) ? title : typed;
}

function numberedSeries(name, count) {
    if (chance(0.45)) return name;
    const number = between(1, Math.min(Number(count), 9));
    return `${name} ${weighted([
        [6, `${number}`],
        [2, `#${number}`],
        [2, `book ${number}`],
        [0.7, `vol ${number}`],
        [0.7, `part ${number}`],
    ])}`;
}

function inventedTitle() {
    const noun = () => pick(words.titleNouns);
    const adjective = () => pick(words.titleAdjectives);
    const place = () => pick(words.titlePlaces);
    const name = () => pick(words.titleNames);
    return weighted([
        [5, () => `The ${adjective()} ${noun()}`],
        [4, () => `The ${noun()} of ${place()}`],
        [3, () => `${noun()} and ${noun()}`],
        [3, () => `The ${noun()}'s ${noun()}`],
        [2, () => `A ${noun()} for ${name()}`],
        [2, () => `The ${adjective()} ${noun()} of ${name()}`],
        [2, () => `${adjective()} ${noun()}s`],
        [1.5, () => `Before the ${noun()}`],
        [1.5, () => `After the ${noun()}`],
        [1, () => `Under the ${adjective()} ${noun()}`],
        [1, () => `Between ${noun()} and ${noun()}`],
        [1, () => `Not the ${noun()}`],
        [1, () => `Without ${name()}`],
        [1, () => `Until ${place()}`],
        [1, () => `The Best ${noun()} in ${place()}`],
        [1, () => `Last ${noun()} to ${place()}`],
        [1, () => `The Year of the ${noun()}`],
        [1, () => `What ${name()} Knew`],
        [1, () => `${pick(["Two", "Three", "Four", "Five", "Seven", "Nine"])} ${noun()}s`],
        [1, () => `The Library of ${place()}`],
        [1, () => `${name()} and the ${adjective()} ${noun()}`],
        [1, () => `Letters from ${place()}`],
        [1, () => `The ${noun()} ${noun()}`],
    ])().replace(/^./, (letter) => letter.toUpperCase());
}

function realTitle() {
    if (chance(0.5)) return pick(pick(nicknameGroups));
    const author = pick(realAuthors);
    const book = pick(realBooks.filter((candidate) => candidate.author === author));
    if (book.series && chance(0.08)) return book.full;
    if (book.series && chance(0.12))
        return chance(0.5) ? book.series : book.series.replace(/,/g, "");
    return typedTitle(book.name);
}

function title() {
    const outside = [
        [18, () => typedTitle(pickFrom(pools.known)[0])],
        [10, () => typedTitle(pickFrom(pools.tricky)[0])],
        [28, () => typedTitle(pickFrom(pools.common))],
        [8, () => typedTitle(inventedTitle())],
        [4, () => numberedSeries(...pickFrom(pools.series))],
    ];
    return weighted(validating ? outside : [[32, realTitle], ...outside])();
}

const REAL_SERIES = [
    ["Harry Potter", 7],
    ["HP", 7],
    ["The Lord of the Rings", 3],
    ["LOTR", 3],
    ["Lord of the Rings", 3],
    ["Red Rising", 6],
    ["The First Law", 3],
    ["First Law", 3],
    ["Jason Bourne", 5],
    ["Dune", 6],
    ["Teddy Fay", 5],
    ["Fairyland", 5],
    ["Ender's Saga", 5],
    ["Star Wars", 9],
    ["Orcs", 3],
];
const seriesEntry = () => (validating || chance(0.5) ? pickFrom(pools.series) : pick(REAL_SERIES));
const series = () => numberedSeries(...seriesEntry());
const seriesName = () => seriesEntry()[0];

function typedAuthor(name) {
    const full = () => {
        const middleless = name.replace(/ (?:[A-Z]\.)+(?= )/g, "");
        const typed = chance(0.5) && middleless.includes(" ") ? middleless : name;
        return weighted([
            [4, typed],
            [3, typed.replace(/\./g, "")],
            [2, typed.replace(/\.(?=[A-Z])/g, " ").replace(/\./g, "")],
        ]);
    };
    return weighted([
        [52, () => lastName(name)],
        [42, full],
        [2, () => (/^[A-Z][a-z]{4,}/.test(name) ? name.split(" ")[0] : full())],
        [4, () => `${lastName(name)}${name.includes(" ") ? `, ${name.split(" ")[0]}` : ""}`],
    ])();
}

function author() {
    const outside = [
        [38, () => typedAuthor(pickFrom(pools.authors))],
        [20, () => typedAuthor(`${pick(words.firstNames)} ${pickFrom(pools.lastNames)}`)],
    ];
    const real = [
        [34, () => typedAuthor(pick(realAuthors))],
        [8, () => pick(words.typedNames)],
    ];
    return weighted(validating ? outside : [...real, ...outside])();
}

// ---------- Ratings and dates ----------

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five"];
const stars = () =>
    weighted([
        [9, 5],
        [7, 4],
        [5, 3],
        [4, 2],
        [4, 1],
    ]);

const dash = () =>
    weighted([
        [6, "-"],
        [3, "–"],
        [1.5, "—"],
    ]);

const digit = (n = stars()) => [[chance(0.88) ? `${n}` : NUMBER_WORDS[n], "RATING"]];
const plural = (n) => (n === 1 && chance(0.85) ? "star" : "stars");

function starsNoun(n = stars()) {
    return [
        [
            weighted([
                [60, `${n} ${plural(n)}`],
                [16, `${NUMBER_WORDS[n]} ${plural(n)}`],
                [12, `${n}/5`],
                [3, `${n} out of 5`],
                [2, `${n} star rating`],
                [2, `${n}-stars`],
                [5, "*".repeat(n)],
            ]),
            "RATING",
        ],
    ];
}

function starsAdjective(n = stars()) {
    return [
        [
            weighted([
                [64, `${n} star`],
                [14, `${n}-star`],
                [14, `${NUMBER_WORDS[n]} star`],
                [3, `${NUMBER_WORDS[n]}-star`],
                [5, `${n}/5`],
                [3, `${n} stars`],
                [2, "*".repeat(n)],
            ]),
            "RATING",
        ],
    ];
}

const comparison = () =>
    weighted([
        [36, "GTE"],
        [24, "GT"],
        [22, "LTE"],
        [24, "LT"],
    ]);

function starsCompared(label = comparison()) {
    const { before, after } = words.rating[label];
    const [low, high] = { GTE: [2, 5], GT: [1, 4], LTE: [1, 4], LT: [2, 5] }[label];
    const n = between(low, high);
    const usesBefore = after.length === 0 || chance(0.45);
    if (usesBefore) {
        const amount = weighted([
            [5, () => starsNoun(n)],
            [4, () => digit(n)],
            [0.4, () => [["a", "O"], ...digit(n)]],
        ])();
        return [[pick(before), label], ...amount];
    }
    if (label === "GTE" && chance(0.35)) {
        return [[`${n}`, "RATING"], ["+", label], ...(chance(0.6) ? [["stars", "RATING"]] : [])];
    }
    const phrase = pick(after);
    if (/^or (more|higher|less|lower|better|fewer)$/.test(phrase) && chance(0.35)) {
        return [...digit(n), [phrase, label], ["stars", "RATING"]];
    }
    return [...(chance(0.75) ? starsNoun(n) : digit(n)), [phrase, label]];
}

function starsRange() {
    const low = between(1, 4);
    const high = between(low + 1, 5);
    return weighted([
        [
            4,
            () => [
                ["between", "RANGE"],
                ...digit(low),
                ["and", "RANGE"],
                ...(chance(0.7) ? starsNoun(high) : digit(high)),
            ],
        ],
        [3, () => [...digit(low), ["to", "RANGE"], ...starsNoun(high)]],
        [
            6,
            () => [
                [`${low}`, "RATING"],
                [dash(), "RANGE"],
                [`${high} stars`, "RATING"],
            ],
        ],
        [1, () => [["from", "O"], ...digit(low), ["to", "RANGE"], ...starsNoun(high)]],
        [1, () => [...starsNoun(low), ["to", "RANGE"], ...starsNoun(high)]],
        [0.6, () => [...digit(low), ["through", "RANGE"], ...starsNoun(high)]],
    ])();
}

const neighbouringStars = (joiner, last) => {
    const n = weighted([
        [1, 1],
        [2, 2],
        [4, 3],
        [7, 4],
    ]);
    return chance(0.85)
        ? [...digit(n), joiner, ...last(n + 1)]
        : [...digit(n + 1), joiner, ...last(n)];
};
const eitherStars = (last) => neighbouringStars(["or", "OR"], last);
const bothStars = (last) => neighbouringStars([chance(0.85) ? "and" : "&", "O"], last);

const plainYear = () =>
    weighted([
        [10, () => between(2019, 2026)],
        [3, () => between(2014, 2018)],
        [1, () => between(2000, 2013)],
    ])();
const year = () => [[`${plainYear()}`, "DATE"]];
const month = () => pick(words.months);

const monthAndYear = () =>
    weighted([
        [7, `${month()} ${plainYear()}`],
        [1, `${month()} of ${plainYear()}`],
        [0.6, `${month()} ${between(1, 28)} ${plainYear()}`],
        [0.6, `${month()} ${between(1, 28)}, ${plainYear()}`],
        [0.6, `${between(1, 12)}/${plainYear()}`],
        [0.5, `${plainYear()}-${`${between(1, 12)}`.padStart(2, "0")}`],
        [0.4, `${between(1, 12)}/${between(1, 28)}/${plainYear()}`],
    ]);

const datePhrase = () =>
    weighted([
        [50, () => `${plainYear()}`],
        [16, monthAndYear],
        [7, () => `${pick(words.seasons)} ${plainYear()}`],
        [18, () => pick(words.relativeDates)],
        [4, () => `${pick(["2010", "2020", "2010", "2020", "2000"])}s`],
        [
            4,
            () =>
                `${pick(["early", "late", "mid", "the end of", "the start of", "the beginning of"])} ${plainYear()}`,
        ],
        [2, month],
    ])();
const date = () => [[datePhrase(), "DATE"]];

function dateWithPreposition() {
    const phrase = datePhrase();
    if (/^(last|this|past|yesterday|\d+ years|\w+ years? ago|a year)/.test(phrase))
        return [[phrase, "DATE"]];
    if (/^[a-z]+ \d{1,2}(,| )|\/\d+\//.test(phrase))
        return [
            ["on", "O"],
            [phrase, "DATE"],
        ];
    const preposition = weighted([
        [12, "in"],
        [7, "from"],
        [2, "during"],
        [1, "back in"],
        [1, "in the year"],
    ]);
    const article = /^\d+s$/.test(phrase) ? [["the", "O"]] : [];
    return [[preposition, "O"], ...article, [phrase, "DATE"]];
}

const comparableDate = () =>
    weighted([
        [62, () => `${plainYear()}`],
        [18, monthAndYear],
        [6, () => `${pick(words.seasons)} ${plainYear()}`],
        [6, month],
        [
            8,
            () =>
                pick([
                    "last year",
                    "this year",
                    "last summer",
                    "last month",
                    "last winter",
                    "last week",
                    "last january",
                ]),
        ],
    ])();

function dateCompared(label = comparison()) {
    const { before, after } = words.date[label];
    if (after.length === 0 || chance(0.62)) {
        const phrase = pick(before);
        if (["pre", "post"].includes(phrase)) {
            return [[chance(0.6) ? `${phrase}-` : phrase, label], ...year()];
        }
        return [
            [phrase, label],
            [comparableDate(), "DATE"],
        ];
    }
    const phrase = pick(after);
    const opening = /onward|and on$/.test(phrase) ? [["from", "O"]] : [];
    return [
        ...opening,
        [phrase === "+" ? `${plainYear()}` : comparableDate(), "DATE"],
        [phrase, label],
    ];
}

function dateRange() {
    const first = between(2014, 2024);
    const second = between(first + 1, 2026);
    const [low, high] = weighted([
        [7, () => [`${first}`, `${second}`]],
        [2, () => [`${month()} ${first}`, `${month()} ${second}`]],
        [1, () => [month(), `${month()} ${second}`]],
        [0.6, () => [month(), month()]],
        [0.5, () => [`${pick(words.seasons)} ${first}`, `${pick(words.seasons)} ${second}`]],
        [0.4, () => [`${first}`, "last year"]],
    ])();
    return weighted([
        [
            5,
            () => [
                ["between", "RANGE"],
                [low, "DATE"],
                ["and", "RANGE"],
                [high, "DATE"],
            ],
        ],
        [
            3,
            () => [
                ["from", "O"],
                [low, "DATE"],
                ["to", "RANGE"],
                [high, "DATE"],
            ],
        ],
        [
            3,
            () => [
                [low, "DATE"],
                ["to", "RANGE"],
                [high, "DATE"],
            ],
        ],
        [
            5,
            () => [
                [`${first}`, "DATE"],
                [dash(), "RANGE"],
                [`${second}`, "DATE"],
            ],
        ],
        [
            1,
            () => [
                [low, "DATE"],
                [pick(["through", "until", "thru", "till"]), "RANGE"],
                [high, "DATE"],
            ],
        ],
        [
            0.6,
            () => [
                ["between", "RANGE"],
                [low, "DATE"],
                ["to", "RANGE"],
                [high, "DATE"],
            ],
        ],
    ])();
}

function dateWindow() {
    const first = between(2014, 2022);
    const opening = pick([
        ["after", "GT"],
        ["after", "GT"],
        ["since", "GTE"],
    ]);
    const middle = pick(["and", "but", ""]);
    return [
        opening,
        [`${first}`, "DATE"],
        ...(middle ? [[middle, "O"]] : []),
        ["before", "LT"],
        [`${between(first + 2, 2026)}`, "DATE"],
    ];
}

// ---------- Other filters ----------

/** "that|has reviews" means "that" is filler and the rest carries the label. */
function phraseWithOpening(phrase, label) {
    const [opening, rest] = phrase.includes("|") ? phrase.split("|") : ["", phrase];
    return opening
        ? [
              [opening, "O"],
              [rest, label],
          ]
        : [[rest, label]];
}

const scaleKey = (table, weights) => weighted(weights.filter(([, key]) => table[key]));
const SCALE_WEIGHTS = [
    [8, "5"],
    [3, "4"],
    [3, "3"],
    [3, "2"],
    [5, "1"],
];
const scaleWord = (table) => [[pick(table[scaleKey(table, SCALE_WEIGHTS)]), "RATING"]];
const BASE_VERBS = [
    "like",
    "like",
    "like",
    "love",
    "love",
    "love",
    "really like",
    "really like",
    "hate",
    "hate",
    "dislike",
    "enjoy",
];

const text = () =>
    pickFrom(pools.text)
        .split(" ")
        .map((word) => [word, isSmall(word) ? "O" : "TEXT"]);

const SLOTS = {
    title: () => [
        [
            weighted([
                [85, title],
                [15, series],
            ])(),
            "TITLE",
        ],
    ],
    series: () => [[seriesName(), "TITLE"]],
    "the series": () => {
        const name = seriesName();
        return [...(/^the /i.test(name) ? [] : [["the", "O"]]), [name, "TITLE"]];
    },
    author: () => [[author(), "AUTHOR"]],
    "author's": () => {
        const name = author().replace(/,.*/, "");
        return [
            [chance(0.85) ? `${name}'s` : `${name}${name.endsWith("s") ? "'" : "s"}`, "AUTHOR"],
        ];
    },
    stars: () => starsNoun(),
    star: () => starsAdjective(),
    digit: () => digit(),
    "stars>": () => starsCompared(),
    "stars-": starsRange,
    "stars|": () => eitherStars(starsNoun),
    "star|": () => eitherStars(starsAdjective),
    "digit|": () => eitherStars(digit),
    "stars&": () => bothStars(starsNoun),
    "star&": () => bothStars(starsAdjective),
    "digit&": () => bothStars(digit),
    year,
    date,
    "in date": dateWithPreposition,
    "date>": () => dateCompared(),
    "date-": dateRange,
    "date window": dateWindow,
    loved: () => scaleWord(words.verbs),
    like: () => [[pick(BASE_VERBS), "RATING"]],
    best: () =>
        chance(0.6) ? [[pick(words.adjectives[5]), "RATING"]] : scaleWord(words.adjectives),
    okay: () => [[pick(words.adjectives[2]), "RATING"]],
    quality: () => [[pick(words.quality), "RATING"]],
    faves: () => scaleWord(words.scaleNouns),
    rev: () => [[pick(words.reviewedKeywords), "REVIEWED"]],
    revAdj: () => [[pick(words.reviewedAdjectives), "REVIEWED"]],
    revThat: () => phraseWithOpening(pick(words.reviewedPhrases), "REVIEWED"),
    unrev: () => [[pick(words.unreviewedKeywords), "UNREVIEWED"]],
    unrevAdj: () => [[pick(words.unreviewedAdjectives), "UNREVIEWED"]],
    unrevThat: () => phraseWithOpening(pick(words.unreviewedPhrases), "UNREVIEWED"),
    undated: () => [[pick(words.undatedKeywords), "UNDATED"]],
    undatedThat: () => phraseWithOpening(pick(words.undatedPhrases), "UNDATED"),
    text,
};

function fill(template) {
    return template.split(/(\{[^}]+\}|\[[^\]]+\]|[,?](?=\s|$))/).flatMap((part) => {
        const piece = part.trim();
        if (!piece) return [];
        if (piece.startsWith("{")) return SLOTS[piece.slice(1, -1)]();
        if (piece.startsWith("[")) return [piece.slice(1, -1).split("|")];
        return [[piece, "O"]];
    });
}

// ---------- Whole searches ----------

/** Each filter as a bare keyword, in front of "books", and behind "books". */
const FILTERS = {
    rating: {
        keyword: () =>
            weighted([
                [6, "{stars}"],
                [4, "{star}"],
                [6, "{stars>}"],
                [2, "{stars-}"],
                [3, "{faves}"],
                [1, "{stars|}"],
            ]),
        front: () =>
            weighted([
                [8, "{star}"],
                [7, "{best}"],
                [3, "{stars>}"],
                [1, "{stars-}"],
                [1, "{star|}"],
            ]),
        back: () =>
            weighted([
                [3, "rated {digit}"],
                [3, "rated {stars}"],
                [3, "with {stars}"],
                [2, "that got {stars}"],
                [3, "you gave {stars}"],
                [1, "you gave a {digit}"],
                [1, "with a rating of {digit}"],
                [6, "rated {stars>}"],
                [5, "with {stars>}"],
                [2, "{stars>}"],
                [1, "that are {stars>}"],
                [2, "rated {stars-}"],
                [1, "with {stars-}"],
                [5, "you {loved}"],
                [3, "that you {loved}"],
                [1, "i {loved}"],
                [1, "you thought were {okay}"],
                [1, "that are {star}"],
                [1, "rated {digit|}"],
                [1, "that he {loved}"],
            ]),
        without: () =>
            weighted([
                [4, "{stars}"],
                [3, "{star}"],
                [3, "rated {digit}"],
                [1, "rated {stars>}"],
                [1, "{stars>}"],
            ]),
    },
    date: {
        keyword: () =>
            weighted([
                [8, "{date}"],
                [5, "{date>}"],
                [2, "{date-}"],
                [1, "{year} [or|OR] {year}"],
            ]),
        front: () =>
            weighted([
                [8, "{year}"],
                [1, "{date}"],
            ]),
        back: () =>
            weighted([
                [8, "{in date}"],
                [4, "read {in date}"],
                [3, "you read {in date}"],
                [2, "that you read {in date}"],
                [4, "{date>}"],
                [3, "read {date>}"],
                [2, "you read {date>}"],
                [2, "{date-}"],
                [1, "read {date-}"],
                [1, "you finished {date>}"],
                [1, "from {year} [or|OR] {year}"],
            ]),
        without: () =>
            weighted([
                [4, "{date}"],
                [4, "from {date}"],
                [2, "{in date}"],
                [1, "read {in date}"],
                [1, "{date>}"],
            ]),
    },
    author: {
        keyword: () =>
            weighted([
                [12, "{author}"],
                [1, "by {author}"],
                [1.5, "{author} [or|OR] {author}"],
            ]),
        front: () => "{author}",
        back: () =>
            weighted([
                [14, "by {author}"],
                [2, "from {author}"],
                [2, "written by {author}"],
                [2, "by {author} [or|OR] {author}"],
                [0.6, "by {author} and {author}"],
            ]),
        without: () =>
            weighted([
                [5, "{author}"],
                [5, "by {author}"],
            ]),
    },
    title: {
        keyword: () =>
            weighted([
                [12, "{title}"],
                [1, "{title} [or|OR] {title}"],
            ]),
        front: () => "{series}",
        back: () =>
            weighted([
                [3, "called {title}"],
                [3, "in {the series} series"],
                [2, "from {series}"],
                [2, "in {series}"],
                [1, "named {title}"],
            ]),
        without: () => "{title}",
    },
    reviewed: {
        keyword: () => "{rev}",
        front: () => "{revAdj}",
        back: () => "{revThat}",
        without: () => "{revAdj}",
    },
    unreviewed: {
        keyword: () => "{unrev}",
        front: () => "{unrevAdj}",
        back: () => "{unrevThat}",
        without: () => "{unrevAdj}",
    },
    undated: {
        keyword: () => "{undated}",
        front: () => "{undated}",
        back: () => "{undatedThat}",
        without: () => "{undated}",
    },
    text: {
        keyword: () => "{text}",
        front: () => "{text}",
        back: () =>
            weighted([
                [8, "about {text}"],
                [2, "on {text}"],
                [2, "with {text}"],
                [2, "that mention {text}"],
                [1, "mentioning {text}"],
            ]),
        without: () =>
            weighted([
                [3, "about {text}"],
                [2, "{text}"],
            ]),
    },
};

function pickFilters(count) {
    const kinds = [];
    while (kinds.length < count) {
        const kind = weighted([
            [15, "rating"],
            [10, "date"],
            [10, "author"],
            [6, "title"],
            [3, "reviewed"],
            [2.4, "unreviewed"],
            [1.5, "undated"],
            [3, "text"],
        ]);
        const clashes =
            kinds.includes(kind) ||
            (kind === "undated" && kinds.includes("date")) ||
            (kind === "date" && kinds.includes("undated")) ||
            (kind === "reviewed" && kinds.includes("unreviewed")) ||
            (kind === "unreviewed" && kinds.includes("reviewed"));
        if (!clashes) kinds.push(kind);
    }
    return kinds;
}
const filterCount = () =>
    weighted([
        [12, 1],
        [52, 2],
        [20, 3],
        [5, 4],
    ]);

function negated(kind, behindNoun = false) {
    if (behindNoun && chance(0.25))
        return [[pick(words.notVerbs), "NOT"], ...fill(FILTERS[kind].without())].flatMap(splitThat);
    const rest = fill(FILTERS[kind].without());
    const needsNot = /^(by|from|rated|read|in|during|back|about)\b/.test(rest[0][0]);
    return [
        [
            needsNot ? pick(["not", "not", "but not", "and not", "just not"]) : pick(words.not),
            "NOT",
        ],
        ...rest,
    ];
}
const splitThat = (segment) => {
    const match =
        segment[1] === "NOT" && segment[0].match(/^(that|which)(?: (are|is|were))? (.+)$/);
    return match
        ? [
              [match[2] ? `${match[1]} ${match[2]}` : match[1], "O"],
              [match[3], "NOT"],
          ]
        : [segment];
};

const NEGATABLE = ["rating", "date", "author", "title", "text"];

function keywordSearch() {
    const kinds = pickFilters(filterCount());
    const parts = kinds.map((kind) =>
        NEGATABLE.includes(kind) && kinds.length > 1 && chance(0.07)
            ? negated(kind)
            : fill(FILTERS[kind].keyword()),
    );
    // A negation reads as applying to the first thing after it, so it never opens the search here.
    const ordered = shuffle(parts).sort((a, b) => (a[0][1] === "NOT") - (b[0][1] === "NOT"));
    if (!kinds.includes("title") && !kinds.includes("rating") && kinds.length > 1 && chance(0.08))
        ordered.push(digit());
    const separator = weighted([
        [88, []],
        [9, [[",", "O"]]],
        [3, [["and", "O"]]],
    ]);
    const segments = ordered.flatMap((part, index) =>
        index === 0 ? part : [...separator, ...part],
    );
    if (chance(0.12)) segments.splice(chance(0.5) ? 0 : segments.length, 0, ["books", "O"]);
    return segments;
}

function phraseSearch(count = filterCount()) {
    const kinds = pickFilters(count);
    const front = [];
    const back = [];
    for (const kind of kinds) {
        if (NEGATABLE.includes(kind) && chance(0.08))
            back.push({ segments: negated(kind, true), last: true });
        else if (front.length < 2 && chance(front.length === 0 ? 0.5 : 0.25))
            front.push({ kind, segments: fill(FILTERS[kind].front()) });
        else back.push({ segments: fill(FILTERS[kind].back()), last: false });
    }
    const frontOrder = [
        "unreviewed",
        "reviewed",
        "undated",
        "rating",
        "date",
        "author",
        "title",
        "text",
    ];
    if (chance(0.8)) front.sort((a, b) => frontOrder.indexOf(a.kind) - frontOrder.indexOf(b.kind));
    const orderedBack = shuffle(back).sort((a, b) => a.last - b.last);

    const segments = [];
    const lead = chance(count === 0 ? 0.95 : 0.2) ? pickFrom(pools.requests) : "";
    if (lead) segments.push([lead, "O"]);
    segments.push(...front.flatMap((part) => part.segments));
    const nouns =
        lead || front.length
            ? words.nouns.filter((noun) => !/^(the|all) /.test(noun))
            : words.nouns;
    segments.push([pick(nouns), "O"]);
    orderedBack.forEach((part, index) => {
        const canTakeThatAre =
            /^(NOT|UNREVIEWED|UNDATED)$/.test(part.segments[0][1]) &&
            /^(not|un)/.test(part.segments[0][0]);
        const connector = weighted([
            [70, ""],
            [16, "and"],
            [7, ","],
            [part.last ? 0 : 4, "but"],
            [canTakeThatAre ? 12 : 0, "that are"],
        ]);
        if (index > 0 && connector) segments.push([connector, "O"]);
        segments.push(...part.segments);
    });
    if (words.questionLeads.includes(lead) && chance(0.45)) segments.push(["?", "O"]);
    else if (chance(0.05)) segments.push([pickFrom(pools.closers), "O"]);
    return segments;
}

function readShapes() {
    const shapes = [];
    let weight = 1;
    let keep = false;
    for (const line of lines("searches.txt")) {
        if (line.startsWith("@")) {
            weight = Number(line.match(/@weight ([\d.]+)/)[1]);
            keep = line.includes("@keep");
        } else shapes.push({ template: line, weight, keep });
    }
    return shapes;
}

const SLOT_LABELS = [
    [/date-|stars-|RANGE/, "RANGE"],
    [/date>|date window|stars>|GTE|GT|LTE|LT/, "comparison"],
    [/\bOR\b|[|]\}/, "OR"],
    [/\bNOT\b/, "NOT"],
    [/undated|UNDATED/, "UNDATED"],
    [/unrev|UNREVIEWED/, "UNREVIEWED"],
    [/rev|REVIEWED/, "REVIEWED"],
    [/text|TEXT/, "TEXT"],
    [/date|year|DATE/, "DATE"],
    [/star|digit|best|faves|loved|like\}|okay|quality|RATING/, "RATING"],
    [/author/, "AUTHOR"],
    [/title|series/, "TITLE"],
];

/** Holds out the same share of shapes for every label, going by the rarest label a shape contains. */
function splitShapes() {
    const groups = {};
    const pool = { train: [], valid: [] };
    for (const shape of readShapes()) {
        if (shape.keep) pool.train.push(shape);
        else {
            const slots = (shape.template.match(/\{[^}]+\}|\|[A-Z]+\]/g) ?? []).join(" ");
            const group = SLOT_LABELS.find(([pattern]) => pattern.test(slots))?.[1] ?? "O";
            (groups[group] ??= []).push(shape);
        }
    }
    const counts = {};
    for (const [group, shapes] of Object.entries(groups)) {
        const heldOutCount = Math.round(shapes.length * HELD_OUT_SHARE);
        const mixed = shuffle(shapes);
        pool.valid.push(...mixed.slice(0, heldOutCount));
        pool.train.push(...mixed.slice(heldOutCount));
        counts[group] = `${heldOutCount} of ${shapes.length}`;
    }
    return { pool, counts };
}
const { pool: shapePool, counts: heldOutShapes } = splitShapes();
const weightedShapes = {
    train: shapePool.train.map(({ template, weight }) => [weight, template]),
    // Rarer shapes are the interesting ones here, so validation draws them all equally.
    valid: shapePool.valid.map(({ template }) => [1, template]),
};
const templateSearch = () => fill(weighted(weightedShapes[validating ? "valid" : "train"]));

/** The search without its names: labels for the marked words, and the filler as written. */
function skeleton(segments) {
    const parts = segments.map(([value, label]) => (label === "O" ? value.toLowerCase() : label));
    return parts.filter((part, index) => part !== parts[index - 1]).join(" ");
}
const labelOrder = (segments) => skeleton(segments.filter(([, label]) => label !== "O"));

function composedSearch() {
    for (;;) {
        const segments = chance(0.5) ? phraseSearch(chance(0.06) ? 0 : undefined) : keywordSearch();
        const order = labelOrder(segments);
        const heldOut = order.includes(" ") && isHeldOut(order);
        if (heldOut === validating) return segments;
    }
}

const makeSearch = () => (chance(0.84) ? templateSearch() : composedSearch());

const STARTS_A_SENTENCE =
    /^(what|which|did|do|does|have|has|is|are|was|who|when|where|how|why|can|could|would|should|may|show|give|list|find|tell|get|got|i|i'm|it's|it|u|ya|you|only|just|any|see|also|and|now|looking|search|filter|wdyt|whatd|whats|hows|ever|thinking)\b/i;

/** Wraps a search in the things people say around a request. */
function withChat(segments) {
    const before = [];
    const after = [];
    const isSentence = segments[0][1] === "O" && STARTS_A_SENTENCE.test(segments[0][0]);
    if (chance(0.07)) before.push(pickFrom(pools.openers));
    if (chance(0.03)) before.push(pickFrom(pools.reasons));
    if (!isSentence && chance(0.09)) before.push(pickFrom(pools.requests));
    if (chance(0.015)) after.push(pickFrom(pools.reasons));
    else if (chance(0.08)) after.push(pickFrom(pools.closers));
    if (chance(0.015)) after.push(pickFrom(pools.closers));

    const body = [...segments];
    if (chance(0.03) && body.length > 1) {
        const spots = body.flatMap(([value, label], index) =>
            index > 0 &&
            !JOINING.has(label) &&
            !JOINING.has(body[index - 1][1]) &&
            !/^\W/.test(value)
                ? [index]
                : [],
        );
        if (spots.length) body.splice(pick(spots), 0, [pickFrom(pools.middles), "O"]);
    }
    const spoken = (phrases, isBefore) =>
        phrases.flatMap((phrase) => {
            const comma = chance(0.2) ? [[",", "O"]] : [];
            return isBefore ? [[phrase, "O"], ...comma] : [...comma, [phrase, "O"]];
        });
    return [...spoken(before, true), ...body, ...spoken(after, false)];
}
const JOINING = new Set(["GTE", "GT", "LTE", "LT", "RANGE"]);

// ---------- Typing: case, typos, missing marks, unfinished words ----------

const mapText = (segments, change) =>
    segments.map(([words, label], index) => [change(words, index, label), label]);
const withoutAccents = (value) =>
    value.normalize("NFD").replace(/\p{M}/gu, "").replace(/ø/g, "o").replace(/ł/g, "l");

function applyCase(segments) {
    const style = weighted([
        [66, "lower"],
        [22, "typed"],
        [8, "sentence"],
        [2, "upper"],
        [3, "title"],
    ]);
    if (style === "typed") return segments;
    const lowered = mapText(segments, (value) => value.toLowerCase());
    if (style === "upper") return mapText(segments, (value) => value.toUpperCase());
    if (style === "title")
        return mapText(lowered, (value) =>
            value.replace(/(^|\s)\p{L}/gu, (match) => match.toUpperCase()),
        );
    if (style === "sentence")
        return mapText(lowered, (value, index) =>
            index === 0 ? value.replace(/^\p{L}/u, (letter) => letter.toUpperCase()) : value,
        );
    return lowered;
}

const KEYBOARD = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
function neighborKey(letter) {
    const row = KEYBOARD.find((keys) => keys.includes(letter.toLowerCase()));
    if (!row) return letter;
    const position = row.indexOf(letter.toLowerCase());
    return row[position + (position === 0 || (position < row.length - 1 && chance(0.5)) ? 1 : -1)];
}

function misspell(word) {
    const i = between(1, word.length - 2);
    return weighted([
        [4, word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2)],
        [4, word.slice(0, i) + word.slice(i + 1)],
        [2, word.slice(0, i) + word[i] + word.slice(i)],
        [2, word.slice(0, i) + neighborKey(word[i]) + word.slice(i + 1)],
    ]);
}

function addTypo(segments) {
    const spots = segments.flatMap(([value], index) =>
        [...value.matchAll(segments.length > 1 ? /\p{L}{4,}/gu : /\p{L}{5,}/gu)].map((match) => ({
            index,
            match,
        })),
    );
    if (!spots.length) return segments;
    const { index, match } = pick(spots);
    return mapText(segments, (value, i) =>
        i === index
            ? value.slice(0, match.index) +
              misspell(match[0]) +
              value.slice(match.index + match[0].length)
            : value,
    );
}

const NAME_LABELS = new Set(["TITLE", "AUTHOR", "TEXT"]);
const escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wholeWord = (value) => new RegExp(`(?<![\\p{L}\\d'])${escaped(value)}(?![\\p{L}\\d'])`, "iu");

/** Mistypes a filter word or filler the way people do: "reveiw", "atleast", "5star". */
function misspellFilter(segments) {
    const options = [];
    segments.forEach(([value, label], index) => {
        if (NAME_LABELS.has(label)) return;
        const weight = label === "O" ? 1 : 3;
        for (const { word, mistakes } of joinedWords)
            if (wholeWord(word).test(value)) options.push([weight, { index, word, mistakes }]);
        for (const [word] of value.matchAll(/[\p{L}']+/gu)) {
            const mistakes = misspellings.get(word.toLowerCase());
            if (mistakes) options.push([weight, { index, word, mistakes }]);
        }
    });
    if (!options.length) return segments;
    const { index, word, mistakes } = weighted(options);
    const mistake = pick(mistakes);
    return mapText(segments, (value, i) =>
        i === index ? value.replace(wholeWord(word), () => mistake) : value,
    );
}

function cutShort(segments) {
    const [value, label] = segments.at(-1);
    const last = value.match(/[\p{L}\d]+$/u)?.[0];
    if (!last || last.length < 4) return segments;
    const isYear = /^\d{4}$/.test(last);
    if (label === "TITLE" && isYear) return segments;
    const isStar = label === "RATING" && /^stars?$/i.test(last);
    const shortest = isYear
        ? 2
        : isStar
          ? 1
          : segments.length === 1 && !value.includes(" ")
            ? 4
            : 3;
    if (shortest >= last.length) return segments;
    const kept = last.slice(0, between(shortest, last.length - 1));
    return [...segments.slice(0, -1), [value.slice(0, value.length - last.length) + kept, label]];
}

const ATTACHES_LEFT = /^[+\-/,.?!:;')]/;
const ATTACHES_RIGHT = /[-/(]$/;

function joinSegments(segments) {
    return segments.reduce((joined, [value], index) => {
        const glued =
            index === 0 || ATTACHES_LEFT.test(value) || ATTACHES_RIGHT.test(segments[index - 1][0]);
        return joined + (glued ? "" : " ") + value;
    }, "");
}

function mergeFiller(segments) {
    const merged = [];
    for (const [value, label] of segments) {
        const previous = merged.at(-1);
        if (label === "O" && previous?.[1] === "O" && !ATTACHES_LEFT.test(value))
            previous[0] += ` ${value}`;
        else merged.push([value, label]);
    }
    return merged;
}

function typed(segments) {
    let result = segments;
    if (chance(0.7)) result = mapText(result, withoutAccents);
    result = applyCase(result);
    if (chance(0.3))
        result = mapText(result, (value) => value.replace(/(?<=\p{L})'(?=\p{L})/gu, ""));
    else if (chance(0.12)) result = mapText(result, (value) => value.replace(/'/g, "’"));
    if (chance(0.13)) result = misspellFilter(result);
    if (chance(0.03)) result = misspellFilter(result);
    if (chance(0.06)) result = addTypo(result);
    if (chance(0.06)) result = cutShort(result);
    // The contract glues a leading apostrophe to the word before it, so only the first segment may keep one.
    result = result.map(([value, label], index) => [
        index > 0 && label !== "O" ? value.replace(/^['’]/, "") : value,
        label,
    ]);
    return mergeFiller(
        result.map(([value, label]) => [value.trim(), label]).filter(([value]) => value),
    );
}

// ---------- Output ----------

const seen = new Map();
let labelConflicts = 0;

function wordLabels(segments) {
    return segments
        .map(([value, label]) =>
            value
                .split(/\s+/)
                .map(() => label)
                .join(" "),
        )
        .join(" ");
}

const trainSkeletons = new Set();
const trainNames = new Set();
const trainAuthorWords = new Set();
const nameWords = (name) =>
    name
        .toLowerCase()
        .split(/[^\p{L}]+/u)
        .map(nameKey)
        .filter((word) => word.length > 2);

/** True when nothing in a validation search was in training: not its shape, titles or authors. */
function isUnseen(core) {
    if (trainSkeletons.has(skeleton(core))) return false;
    return core.every(([value, label]) => {
        if (label === "TITLE") return !trainNames.has(nameKey(value));
        if (label === "AUTHOR") return nameWords(value).some((word) => !trainAuthorWords.has(word));
        return true;
    });
}

function remember(core) {
    trainSkeletons.add(skeleton(core));
    for (const [value, label] of core) {
        if (label === "TITLE") trainNames.add(nameKey(value));
        if (label === "AUTHOR") nameWords(value).forEach((word) => trainAuthorWords.add(word));
    }
}

function makeSet(size) {
    const examples = [];
    while (examples.length < size) {
        const core = makeSearch();
        if (validating && !isUnseen(core)) continue;
        const segments = typed(withChat(core));
        const key = joinSegments(segments).toLowerCase();
        const labels = wordLabels(segments);
        if (seen.has(key)) {
            if (seen.get(key) !== labels) labelConflicts++;
            continue;
        }
        if (
            validating &&
            (trainSkeletons.has(skeleton(segments)) ||
                segments.some(
                    ([value, label]) => label === "TITLE" && trainNames.has(nameKey(value)),
                ))
        )
            continue;
        if (!validating) {
            remember(core);
            remember(segments);
        }
        seen.set(key, labels);
        examples.push(segments);
    }
    return examples;
}

function summarize(name, examples) {
    const counts = Object.fromEntries(LABELS.map((label) => [label, 0]));
    const filtersPerSearch = {};
    for (const segments of examples) {
        for (const [value, label] of segments) counts[label] += value.split(/\s+/).length;
        const kinds = new Set(
            segments
                .map(([, label]) => label)
                .filter((label) =>
                    /^(TITLE|AUTHOR|TEXT|RATING|DATE|(UN)?REVIEWED|UNDATED)$/.test(label),
                ),
        );
        filtersPerSearch[kinds.size] = (filtersPerSearch[kinds.size] ?? 0) + 1;
    }
    console.log(
        `\n${name}: ${examples.length} searches, by number of kinds of filter: ${JSON.stringify(filtersPerSearch)}`,
    );
    console.table(counts);
    const lengths = examples
        .map((segments) => joinSegments(segments).split(/\s+/).length)
        .sort((a, b) => a - b);
    const at = (share) => lengths[Math.floor((lengths.length - 1) * share)];
    console.log(
        `Words per search: 10% ${at(0.1)}, 25% ${at(0.25)}, median ${at(0.5)}, 75% ${at(0.75)}, 90% ${at(0.9)}, longest ${at(1)}`,
    );
}

function summarizeSplit() {
    console.log("\nHeld out for validation, never used in training");
    console.log("Sentence shapes, by rarest label:", heldOutShapes);
    const sizes = Object.entries(pools).map(([name, { train, valid }]) => [
        name,
        `${valid.length} of ${train.length + valid.length}`,
    ]);
    console.log("Names and phrases:", Object.fromEntries(sizes));
}

// Training goes first so that the most basic searches land there, not in validation.
const train = makeSet(TRAIN_SIZE);
validating = true;
const valid = makeSet(VALID_SIZE);

mkdirSync(outputFolder, { recursive: true });
for (const [name, examples] of [
    ["train", train],
    ["valid", valid],
]) {
    const file = join(outputFolder, `${name}.jsonl`);
    writeFileSync(file, examples.map((segments) => JSON.stringify({ segments })).join("\n") + "\n");
    summarize(file, examples);
}
console.log(`Repeats skipped because the labels differed from an earlier copy: ${labelConflicts}`);
summarizeSplit();
