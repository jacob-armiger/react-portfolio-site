/** Fewest edits (insert, delete, replace, or swap two neighbors) between two words. */
function editDistance(a: string, b: string) {
    const rows = [Array.from({ length: b.length + 1 }, (_, j) => j)];
    for (let i = 1; i <= a.length; i++) {
        rows[i] = [i];
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
            }
        }
    }
    return rows[a.length][b.length];
}

/**
 * The words nearest to a misspelled one, or none if nothing is close enough. Longer
 * words may be further off, since a stray letter changes them less.
 */
export function closestWords(typed: string, words: Iterable<string>) {
    if (typed.length < 4) return [];
    const allowed = typed.length < 8 ? 1 : 2;
    let best = Infinity;
    let closest: string[] = [];

    for (const word of words) {
        if (word[0] !== typed[0] && word[1] !== typed[1]) continue;
        const whole = editDistance(typed, word);
        // Half a point worse than a whole word, so an unfinished word still finds its book.
        const starts = typed.length < 5 ? [] : [-1, 0, 1].map((extra) => word.slice(0, typed.length + extra));
        const distance = Math.min(whole, ...starts.map((start) => editDistance(typed, start) + 0.5));
        if (distance >= allowed + 1 || distance > best) continue;
        if (distance < best) closest = [];
        best = distance;
        closest.push(word);
    }
    return closest;
}
