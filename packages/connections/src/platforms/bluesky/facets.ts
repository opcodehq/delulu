import { graphemeCount } from "@delulu/core/publishing/bluesky";
import axios from "axios";
import { Effect } from "effect";
import { validDid } from "./checkpoint";

// Keep links as a single token, even when their path includes a handle.
const tokens =
  /https?:\/\/[^\s<>]+|(?<![\w@])@(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z][a-z\d-]{0,62}(?![\w-])|(?<!\S)[#＃](?!\uFE0F)(?:(?!\u20e2)[^\s\u00ad\u2060\u200b-\u200d])+/giu;
const punctuation = /[.,!?;:]+$/;
const utf8 = new TextEncoder();

const tagPunctuation = /\p{P}+$/u;
const tagContent = /[^\d\p{P}]/u;
function facet(token: string, identities: Map<string, string | undefined>) {
  if (token.startsWith("@")) {
    const did = identities.get(token.slice(1).toLowerCase());
    return did ? { $type: "app.bsky.richtext.facet#mention", did } : undefined;
  }
  if (token.startsWith("#") || token.startsWith("＃")) {
    const tag = token.slice(1);
    if (
      tagContent.test(tag) &&
      utf8.encode(tag).length <= 640 &&
      graphemeCount(tag) <= 64
    ) {
      return { $type: "app.bsky.richtext.facet#tag", tag };
    }
    return;
  }
  return URL.canParse(token)
    ? { $type: "app.bsky.richtext.facet#link", uri: token }
    : undefined;
}
export const postFacets = (text: string) =>
  Effect.gen(function* () {
    const matches = Array.from(text.matchAll(tokens));
    const handles = [
      ...new Set(
        matches
          .filter((m) => m[0].startsWith("@"))
          .map((m) => m[0].slice(1).toLowerCase())
      ),
    ];
    const resolved = yield* Effect.forEach(
      handles,
      (handle) =>
        Effect.promise(async () => {
          try {
            const { data } = await axios.get(
              "https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle",
              { params: { handle }, timeout: 5000, maxRedirects: 0 }
            );
            return typeof data?.did === "string" && validDid.test(data.did)
              ? data.did
              : undefined;
          } catch {
            return undefined;
          }
        }),
      { concurrency: 4 }
    );
    const identities = new Map(
      handles.map((handle, index) => [handle, resolved[index]])
    );
    const facets = [];
    let cursor = 0;
    let offset = 0;
    for (const match of matches) {
      const raw = match[0];
      const token = raw.replace(
        raw.startsWith("#") || raw.startsWith("＃")
          ? tagPunctuation
          : punctuation,
        ""
      );
      const feature = facet(token, identities);
      if (!feature) {
        continue;
      }
      const byteStart =
        offset + utf8.encode(text.slice(cursor, match.index)).length;
      offset = byteStart + utf8.encode(token).length;
      cursor = match.index + token.length;
      facets.push({
        index: { byteStart, byteEnd: offset },
        features: [feature],
      });
    }
    return facets;
  });
