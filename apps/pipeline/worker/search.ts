const SPACES = /\s+/;
const ASCII_CAPITALS = /[A-Z]/g;

/** What SQLite's lower() does: it leaves letters like "É" as they are. */
const sqlLower = (text: string) =>
  text.replace(ASCII_CAPITALS, (letter) => letter.toLowerCase());

/**
 * Every word must appear somewhere, in either form: "élodie" also finds
 * "Élodie", which lower() turns into "Élodie" again. D1 rejects LIKE patterns
 * over 50 bytes, so callers match with instr() and bind both forms.
 */
export const searchWords = (search?: string): [string, string][] =>
  (search ?? "")
    .split(SPACES)
    .filter(Boolean)
    .slice(0, 10)
    .map((word) => [
      sqlLower(word.toLowerCase()),
      sqlLower(word.toUpperCase()),
    ]);
