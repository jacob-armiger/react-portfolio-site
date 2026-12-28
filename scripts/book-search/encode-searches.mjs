// Turns labeled searches into model inputs with the page's own tokenizer, so training and the site always agree.
// node --experimental-strip-types encode-searches.mjs <vocab.txt> <searches.jsonl> <out.jsonl>
import { readFileSync, writeFileSync } from "node:fs";
import { LABELS } from "../../src/utils/bookSearch/labels.ts";
import { createTokenizer } from "../../src/utils/bookSearch/tokenizer.ts";

const [vocabPath, searchesPath, outPath] = process.argv.slice(2);
const tokenizer = createTokenizer(readFileSync(vocabPath, "utf8").trimEnd().split("\n"));

/** Joins segments into the search as typed, keeping which label covers which characters. */
export function joinSegments(segments) {
    let text = "";
    const spans = [];
    for (const [part, label] of segments) {
        const attached = text === "" || /^[+\-/,.?!:;')]/.test(part) || /[-/(]$/.test(text);
        if (!attached) text += " ";
        spans.push({ start: text.length, end: text.length + part.length, label });
        text += part;
    }
    return { text, spans };
}

const lines = readFileSync(searchesPath, "utf8").trim().split("\n");
const encoded = lines.map((line) => {
    const { text, spans } = joinSegments(JSON.parse(line).segments);
    const { ids, words } = tokenizer.encode(text);
    const labels = words.map(({ start }) => {
        const span = spans.find((s) => start >= s.start && start < s.end);
        const label = LABELS.indexOf(span?.label);
        if (label === -1) throw new Error(`No valid label at ${start} in: ${line}`);
        return label;
    });
    return JSON.stringify({ ids, pieces: words.map(({ piece }) => piece), labels });
});
writeFileSync(outPath, encoded.join("\n") + "\n");
console.log(`${encoded.length} searches -> ${outPath}`);
