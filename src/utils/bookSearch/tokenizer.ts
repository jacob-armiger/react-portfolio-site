export interface Word {
    /** Lowercased, without accents. */
    word: string;
    /** Where it sits in the original text. */
    start: number;
    end: number;
}

export interface EncodedWord extends Word {
    /** Index in `ids` of the word's first piece. */
    piece: number;
}

export interface Tokenizer {
    encode(text: string): { ids: number[]; words: EncodedWord[] };
}

const MAX_WORD_LENGTH = 100;

// BERT counts every ASCII symbol as punctuation, including ones Unicode does not, like "+" and "$".
const PUNCTUATION = /^[!-/:-@[-`{-~\p{P}]$/u;
const CJK = /^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}]$/u;
const INVISIBLE = /[\p{Mn}\p{Cc}\p{Cf}\ufffd]/gu;

function foldChar(char: string): string {
    return char
        .toLowerCase()
        .normalize("NFD")
        .replace(INVISIBLE, "")
        .replace(/[‘’‛]/, "'")
        .replace(/[“”„‟]/, '"');
}

export function splitWords(text: string): Word[] {
    const words: Word[] = [];
    let open: Word | null = null;
    let end = 0;

    for (const char of text) {
        const start = end;
        end += char.length;

        if (/\s/.test(char)) {
            open = null;
            continue;
        }

        const folded = foldChar(char);
        if (PUNCTUATION.test(folded) || CJK.test(folded)) {
            words.push({ word: folded, start, end });
            open = null;
        } else if (open) {
            open.word += folded;
            open.end = end;
        } else if (folded) {
            open = { word: folded, start, end };
            words.push(open);
        }
    }
    return words;
}

export function createTokenizer(vocab: string[]): Tokenizer {
    const idOf = new Map(vocab.map((piece, id) => [piece, id]));

    function specialId(piece: string): number {
        const id = idOf.get(piece);
        if (id === undefined) throw new Error(`The vocabulary has no ${piece}`);
        return id;
    }

    const unknown = specialId("[UNK]");
    const first = specialId("[CLS]");
    const last = specialId("[SEP]");

    // WordPiece: take the longest known piece from the left; one gap makes the whole word unknown.
    function wordToIds(word: string): number[] {
        if ([...word].length > MAX_WORD_LENGTH) return [unknown];

        const ids: number[] = [];
        let start = 0;
        while (start < word.length) {
            const prefix = start > 0 ? "##" : "";
            let end = word.length;
            let id: number | undefined;
            while (end > start && id === undefined) {
                id = idOf.get(prefix + word.slice(start, end));
                if (id === undefined) end--;
            }
            if (id === undefined) return [unknown];
            ids.push(id);
            start = end;
        }
        return ids;
    }

    return {
        encode(text) {
            const ids = [first];
            const words = splitWords(text).map((word) => {
                const piece = ids.length;
                ids.push(...wordToIds(word.word));
                return { ...word, piece };
            });
            ids.push(last);
            return { ids, words };
        },
    };
}
