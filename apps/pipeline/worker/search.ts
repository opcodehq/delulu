const SPACES = /\s+/;

/**
 * Every word must appear somewhere. D1 rejects LIKE patterns over 50 bytes, so
 * callers match with instr() and bind one value per word.
 */
export const searchWords = (search?: string) =>
  (search ?? "").toLowerCase().split(SPACES).filter(Boolean).slice(0, 10);
