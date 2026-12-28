const LONG = 380;
const MIN_OPENING = 150;
const MAX_OPENING = 290;
const FALLBACK_OPENING = 240;

// Neither reads well just before an ellipsis.
const LOOSE_END = /[\s.,;:!?(—-]+$|\s(?:the|a|an|and|or|but|of|to|from|in|on|with|where|that|is|as|he|by|for)$/i;

/** Splits a long review into the opening shown at first and the rest, which is empty for a short one. */
export function splitReview(review: string) {
    if (review.length <= LONG) return { opening: review, rest: "" };
    let opening = review.slice(0, openingEnd(review));
    while (LOOSE_END.test(opening)) opening = opening.replace(LOOSE_END, "");
    return { opening, rest: review.slice(opening.length) };
}

function openingEnd(review: string) {
    const paragraph = review.indexOf("\n");
    if (paragraph >= 100 && paragraph <= MAX_OPENING) return paragraph;
    const sentences = [...review.slice(0, MAX_OPENING + 1).matchAll(/(?<!\b(?:Mr|Mrs|Ms|Dr|St))[.!?][)”"]?(?=\s)/g)]
        .map((match) => match.index + 1)
        .filter((end) => end > MIN_OPENING);
    return sentences.at(-1) ?? review.lastIndexOf(" ", FALLBACK_OPENING);
}
