const SPACES = /\s+/;
const BEYOND_ASCII = /[^\0-\x7f]/;
/** D1 allows expressions 100 deep. No alphabet has this many letters. */
const MAX_LETTERS = 60;
const TURKISH_CAPITAL_I = "İ";

/** Lowers letter by letter, so "İ" stays one letter instead of becoming two. */
const lower = (text: string) =>
  [...text]
    .map((letter) =>
      letter === TURKISH_CAPITAL_I ? "i" : letter.toLowerCase()
    )
    .join("");

/** The capitals that SQLite's lower() leaves alone, for the letters in a word. */
const capitals = (word: string) =>
  [...new Set(word)].flatMap((letter) => {
    if (letter === "i") {
      return [[TURKISH_CAPITAL_I, letter] as const];
    }
    const upper = letter.toUpperCase();
    return BEYOND_ASCII.test(letter) &&
      upper !== letter &&
      [...upper].length === 1
      ? [[upper, letter] as const]
      : [];
  });

/**
 * SQLite's lower() only knows A to Z. This also lowers every other letter the
 * word uses, so "éléonore" finds "Éléonore" and "привет" finds "ПРИВЕТ".
 * Character codes keep the search itself out of the SQL.
 */
const lowered = (text: string, word: string) =>
  capitals(word)
    .slice(0, MAX_LETTERS)
    .reduce(
      (sql, [from, to]) =>
        `replace(${sql}, char(${from.codePointAt(0)}), char(${to.codePointAt(0)}))`,
      `lower(${text})`
    );

/**
 * Conditions for text that holds every word somewhere. D1 rejects LIKE patterns
 * over 50 bytes, so they match with instr() and bind one word each.
 */
export const matchWords = (columns: readonly string[], search = "") => {
  const text = columns.join(" || char(10) || ");
  return lower(search)
    .split(SPACES)
    .filter(Boolean)
    .slice(0, 10)
    .map((word) => ({ sql: `instr(${lowered(text, word)}, ?) > 0`, word }));
};
