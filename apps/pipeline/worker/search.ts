const SPACES = /\s+/;
const BEYOND_ASCII = /[^\0-\x7f]/;
const MAX_LETTERS = 24;

/**
 * SQLite's lower() only knows A to Z. This also lowers every other letter the
 * search uses, so "éléonore" finds "Éléonore" and "привет" finds "ПРИВЕТ".
 * Character codes keep the search itself out of the SQL.
 */
const lowered = (text: string, search: string) =>
  [...new Set(search)]
    .filter((letter) => BEYOND_ASCII.test(letter))
    .map((letter) => [letter.toUpperCase(), letter])
    .filter(([upper, lower]) => upper !== lower && [...upper!].length === 1)
    .slice(0, MAX_LETTERS)
    .reduce(
      (sql, [upper, lower]) =>
        `replace(${sql}, char(${upper!.codePointAt(0)}), char(${lower!.codePointAt(0)}))`,
      `lower(${text})`
    );

/**
 * Conditions for text that holds every word somewhere. D1 rejects LIKE patterns
 * over 50 bytes, so they match with instr() and bind one word each.
 */
export const matchWords = (columns: readonly string[], search = "") => {
  const wanted = search.toLowerCase();
  const text = lowered(columns.join(" || char(10) || "), wanted);
  return wanted
    .split(SPACES)
    .filter(Boolean)
    .slice(0, 10)
    .map((word) => ({ sql: `instr(${text}, ?) > 0`, word }));
};
