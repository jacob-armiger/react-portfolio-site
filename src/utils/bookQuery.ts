const MONTHS = "january february march april may june july august september october november december".split(" ");
const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const YEAR = "(?:19|20)\\d\\d";
const LEAD = "(?:\\b(?:read|finished)\\s+)?(?:\\b(?:in|from|during)\\s+)?";

// "4/5", "4 stars", "4+", "rated 4", and the same while still being typed.
const RATING = /(?<![\w/#.-])(?:rat(?:ed|ing):?\s*([1-5])(\+?)(?:\s*\/\s*5)?|([1-5])(?:\s*\/(?:\s*5)?|(\+)(?:\s*stars?)?|[\s-]*stars?|\s+sta?$)|(★{1,5}))(?![\w/])/g;
const NUMBERS = ["one", "two", "three", "four", "five"];
const SPELLED_RATING = new RegExp(`\\b(${NUMBERS.join("|")})(?=[\\s-]+(?:stars?\\b|sta?$))`, "g");
const MONTH_YEAR = new RegExp(`${LEAD}\\b(?:(${MONTH})\\.?,?\\s+(${YEAR})|(${YEAR})\\s+(${MONTH}))\\b`, "g");
const ONE_YEAR = new RegExp(`${LEAD}(?<![\\w#'-])(${YEAR})(?![\\w'-])`, "g");
// Short forms, "may" and "march" are too easily ordinary words to count without a year.
const ONE_MONTH = new RegExp(`${LEAD}\\b(${MONTHS.filter((m) => m !== "may" && m !== "march").join("|")})\\b`, "g");

export interface BookQuery {
    /** Ratings that count as a match, or null when the search doesn't mention one. */
    ratings: number[] | null;
    /** Dates to match against "YYYY-MM", or "YYYY" when the month isn't known, with the words they were typed as. */
    dates: { typed: string; read: RegExp }[];
    /** Everything else, to look for in the text. */
    terms: string[];
}

/** Picks the ratings and dates out of a lowercased search, leaving the words. */
export function parseBookQuery(search: string): BookQuery {
    // Next to other words a lone digit is more likely part of a title or series.
    if (/^\s*[1-5]\s*$/.test(search)) return { ratings: [Number(search)], dates: [], terms: [] };

    let ratings: BookQuery["ratings"] = null;
    const dates: BookQuery["dates"] = [];
    const monthNumber = (name: string) =>
        String(MONTHS.findIndex((month) => month.startsWith(name.slice(0, 3))) + 1).padStart(2, "0");
    const addDate = (typed: string, read: string) => {
        dates.push({ typed, read: new RegExp(`^${read}$`) });
        return " ";
    };

    const rest = search
        .replace(SPELLED_RATING, (word) => String(NUMBERS.indexOf(word) + 1))
        .replace(RATING, (_, rated, ratedUp, score, scoreUp, stars) => {
            const lowest = Number(rated ?? score ?? stars.length);
            ratings = ratedUp || scoreUp ? [1, 2, 3, 4, 5].filter((n) => n >= lowest) : [lowest];
            return " ";
        })
        .replace(MONTH_YEAR, (_, month, year, yearFirst, monthLast) => {
            const [m, y] = [month ?? monthLast, year ?? yearFirst];
            return addDate(`${m} ${y}`, `${y}-${monthNumber(m)}`);
        })
        .replace(ONE_YEAR, (_, year) => addDate(year, `${year}(?:-\\d\\d)?`))
        .replace(ONE_MONTH, (_, month) => addDate(month, `\\d{4}-${monthNumber(month)}`));

    return { ratings, dates, terms: rest.split(/\s+/).filter(Boolean) };
}
