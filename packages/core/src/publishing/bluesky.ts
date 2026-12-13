/** A target applies the same language tags to every segment of its thread. */
export function blueskyLanguageIssue(languages: readonly string[] | undefined) {
  if (languages === undefined) {
    return;
  }
  if (
    !Array.isArray(languages) ||
    languages.length < 1 ||
    languages.length > 3
  ) {
    return "Choose one to three Bluesky languages or clear the field.";
  }
  try {
    if (
      languages.every((tag) => typeof tag === "string" && tag.length <= 64) &&
      Intl.getCanonicalLocales([...languages]).length === languages.length
    ) {
      return;
    }
  } catch {
    // Intl rejects malformed language tags.
  }
  return "Enter distinct language tags such as en, hi or pt-BR.";
}
