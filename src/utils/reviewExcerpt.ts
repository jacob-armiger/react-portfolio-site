import bestLines from "../assets/bestLines.json";

const CONTEXT = 90;
const MAX_SENTENCE = 130;

export interface ReviewPart {
    text: string;
    role: "line" | "context" | "cut";
}

/** Splits a review around its best line, or its opening sentence when none has been picked. */
export function excerptReview(id: string, review: string): ReviewPart[] {
    const picked = (bestLines as Record<string, string>)[id];
    const line = picked && review.includes(picked) ? picked : (review.match(/^.+?[.!?](?=\s|$)/s)?.[0] ?? review);
    const start = review.indexOf(line);
    const before = review.slice(0, start);
    const after = review.slice(start + line.length);

    const from = contextStart(before);
    const to = contextEnd(after);

    const parts: ReviewPart[] = [
        { text: before.slice(0, from), role: "cut" },
        { text: before.slice(from), role: "context" },
        { text: line, role: "line" },
        { text: after.slice(0, to), role: "context" },
        { text: after.slice(to), role: "cut" },
    ];
    return parts.filter((part) => part.text);
}

function contextStart(before: string) {
    // Trimmed so a line that opens a paragraph still gets the sentence before it.
    const paragraph = before.trimEnd().lastIndexOf("\n") + 1;
    const sentences = [...before.matchAll(/[.!?]["”)]?\s+(?=\S)/g)].map((m) => m.index + m[0].length);
    const sentence = [paragraph, ...sentences]
        .filter((at) => at >= paragraph && before.length - at <= MAX_SENTENCE)
        .find((at) => at < before.length);
    if (sentence !== undefined) return sentence;
    return Math.max(paragraph, before.indexOf(" ", before.length - CONTEXT) + 1);
}

function contextEnd(after: string) {
    const newline = after.indexOf("\n");
    const paragraph = newline === -1 ? after.length : newline;
    if (paragraph <= MAX_SENTENCE) return paragraph;
    return after.lastIndexOf(" ", CONTEXT);
}
