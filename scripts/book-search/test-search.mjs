// node --experimental-strip-types scripts/book-search/test-search.mjs <model file | --gold> [searches file] [--failures]
// Failures are hidden by default: once you have fixed what they show, the score stops being a fair one.
import { readFileSync } from "node:fs";
import { interpret } from "../../src/utils/bookSearch/interpret.ts";
import { LABELS } from "../../src/utils/bookSearch/labels.ts";
import { matchBooks } from "../../src/utils/bookSearch/matchBooks.ts";
import { parseModel } from "../../src/utils/bookSearch/model.ts";
import { createLabeler } from "../../src/utils/bookSearch/spelling.ts";
import { splitWords } from "../../src/utils/bookSearch/tokenizer.ts";

// The expected books were worked out for this day, so "last year" is 2025.
const TODAY = new Date(2026, 11, 28);

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const books = JSON.parse(read("../../src/assets/books.json")).map((book) => ({
    id: book.id,
    title: [book.Title, book["Part Read"]].filter(Boolean).join(", "),
    author: book.Author,
    review: book["My Review"],
    rating: book["My Rating"] ? Number(book["My Rating"]) : null,
    read: book["Date Read"].slice(0, 7).replace("/", "-"),
}));
const titles = new Map(books.map(({ id, title }) => [id, title]));

function withLabels({ segments, expect, note }) {
    let text = "";
    const words = segments.flatMap(([segment, label]) => {
        const attached = !text || /^[+\-/,.?!:;')]/.test(segment) || /[-/(]$/.test(text);
        if (!attached) text += " ";
        const offset = text.length;
        text += segment;
        return splitWords(segment).map(({ word, start, end }) => ({
            word,
            start: start + offset,
            end: end + offset,
            label,
            score: 1,
        }));
    });
    return { text, words, expect, note };
}

function checkSearches(searches) {
    const problems = [];
    const seen = new Set();
    for (const { text, words, expect } of searches) {
        const key = text.toLowerCase();
        if (seen.has(key)) problems.push(`"${text}" appears twice`);
        seen.add(key);
        for (const { label } of words) if (!LABELS.includes(label)) problems.push(`"${text}" has the unknown label ${label}`);
        for (const id of expect) if (!titles.has(id)) problems.push(`"${text}" expects the unknown book ${id}`);
        if (new Set(expect).size !== expect.length) problems.push(`"${text}" expects a book twice`);
        if (splitWords(text).length !== words.length) problems.push(`"${text}" splits differently once its segments are joined`);
    }
    if (problems.length) throw new Error(`Bad test data:\n${problems.join("\n")}`);
}

const percent = (part, whole) => (whole ? `${((100 * part) / whole).toFixed(1)}%` : "-");

function reportLabels(results) {
    const pairs = results.flatMap(({ words, labeled }) => words.map(({ label }, i) => [label, labeled[i].label]));
    const right = pairs.filter(([wanted, given]) => wanted === given).length;
    const perfect = results.filter(({ words, labeled }) => words.every(({ label }, i) => label === labeled[i].label)).length;

    console.log(`Words labeled right:       ${percent(right, pairs.length)} (${right} of ${pairs.length})`);
    console.log(`Searches fully right:      ${percent(perfect, results.length)} (${perfect} of ${results.length})\n`);
    console.log("Label        Precision   Recall   Words");
    for (const name of LABELS) {
        const wanted = pairs.filter(([label]) => label === name);
        const given = pairs.filter(([, label]) => label === name);
        const both = wanted.filter(([, label]) => label === name).length;
        const cells = [percent(both, given.length).padStart(9), percent(both, wanted.length).padStart(8)];
        console.log(`${name.padEnd(12)} ${cells.join(" ")} ${String(wanted.length).padStart(7)}`);
    }
}

function listTitles(ids) {
    const names = ids.slice(0, 6).map((id) => titles.get(id));
    if (ids.length > names.length) names.push(`${ids.length - names.length} more`);
    return names.join("; ");
}

function reportBooks(results) {
    const failures = results.filter(({ missing, extra }) => missing.length || extra.length);
    const right = results.length - failures.length;
    console.log(`\nSearches with exactly the expected books: ${percent(right, results.length)} (${right} of ${results.length})`);
    if (!showFailures) return;
    for (const { text, words, labeled, note, filters, missing, extra } of failures) {
        console.log(`\n"${text}"${note ? `  (${note})` : ""}`);
        const wrong = words.flatMap(({ word, label }, i) => (label === labeled[i].label ? [] : [`${word}: ${labeled[i].label}, not ${label}`]));
        if (wrong.length) console.log(`  labels   ${wrong.join("; ")}`);
        console.log(`  filters  ${JSON.stringify(filters)}`);
        if (missing.length) console.log(`  missing  ${listTitles(missing)}`);
        if (extra.length) console.log(`  extra    ${listTitles(extra)}`);
    }
}

const [source, searchesFile = "test-searches.jsonl"] = process.argv.slice(2).filter((arg) => arg !== "--failures");
const showFailures = process.argv.includes("--failures");
if (!source) {
    console.error("Usage: node --experimental-strip-types scripts/book-search/test-search.mjs <model file | --gold> [searches file] [--failures]");
    process.exit(1);
}

const searches = read(`data/${searchesFile}`)
    .trim()
    .split("\n")
    .map((line) => withLabels(JSON.parse(line)));
checkSearches(searches);

const label = source === "--gold" ? null : createLabeler(parseModel(new Uint8Array(readFileSync(source)).buffer), books);
const results = searches.map((search) => {
    const labeled = label ? label(search.text) : search.words;
    const filters = interpret(labeled, TODAY);
    const shown = matchBooks(filters, books).map(({ id }) => id);
    return {
        ...search,
        labeled,
        filters,
        missing: search.expect.filter((id) => !shown.includes(id)),
        extra: shown.filter((id) => !search.expect.includes(id)),
    };
});

if (label) reportLabels(results);
reportBooks(results);
