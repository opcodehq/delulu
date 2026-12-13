import { type LinkCard, linkCardIssue } from "./link-card";
export type BlueskyCard = LinkCard;

export function blueskyCardIssue(
  card: BlueskyCard | undefined,
  hasMedia = false
) {
  if (card === undefined) {
    return;
  }
  if (hasMedia) {
    return "Remove the Bluesky link card or the first post’s media.";
  }
  return linkCardIssue(card, "Bluesky");
}

// Intl alone also accepts free text such as "english" as a primary subtag.
const languageCode = /^[a-z]{2,3}(?:-|$)/i;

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
      languages.every(
        (tag) => typeof tag === "string" && languageCode.test(tag)
      ) &&
      Intl.getCanonicalLocales([...languages]).length === languages.length
    ) {
      return;
    }
  } catch {
    // Intl rejects malformed language tags.
  }
  return "Enter distinct language tags such as en, hi or pt-BR.";
}

// Post records use CIDv1 DAG-CBOR with SHA-256 and a DID-based AT URI.
export const blueskyPostCid = /^bafyrei[a-h][a-z2-7]{50}[aeimquy4]$/;
export const blueskyPostUri =
  /^at:\/\/(did:(?:plc:[a-z2-7]{24}|web:[a-zA-Z0-9._:%-]{1,512}))\/app\.bsky\.feed\.post\/(?!\.{1,2}$)([a-zA-Z0-9._:~-]{1,512})$/;
const postLink =
  /^https:\/\/bsky\.app\/profile\/([a-zA-Z0-9._:%-]{1,520})\/post\/([a-zA-Z0-9._:~-]{1,512})\/?(?:\?[^\s#]*)?$/;
const handlePattern =
  /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/i;

export function parseBlueskyPost(value: string) {
  if (value.length > 1500) {
    return;
  }
  const match = blueskyPostUri.exec(value) ?? postLink.exec(value);
  if (!match || match[2] === "." || match[2] === "..") {
    return;
  }
  const [, actor, key] = match;
  if (actor.startsWith("did:")) {
    if (!blueskyPostUri.test(`at://${actor}/app.bsky.feed.post/${key}`)) {
      return;
    }
    return { actor, key };
  }
  if (actor.length <= 253 && handlePattern.test(actor)) {
    return { actor: actor.toLowerCase(), key };
  }
}
