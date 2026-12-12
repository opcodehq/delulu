import axios from "axios";
import { Effect } from "effect";
import { validDid } from "./checkpoint";

// Keep links as a single token, even when their path includes a handle.
const tokens =
  /https?:\/\/[^\s<>]+|(?<![\w@])@(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z][a-z\d-]{0,62}(?![\w-])/gi;
const punctuation = /[.,!?;:]+$/;
const utf8 = new TextEncoder();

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
    for (const match of matches) {
      const token = match[0].replace(punctuation, "");
      const mention = token.startsWith("@");
      const did = mention
        ? identities.get(token.slice(1).toLowerCase())
        : undefined;
      if (mention ? !did : !URL.canParse(token)) {
        continue;
      }
      const byteStart = utf8.encode(text.slice(0, match.index)).length;
      facets.push({
        index: { byteStart, byteEnd: byteStart + utf8.encode(token).length },
        features: [
          did
            ? { $type: "app.bsky.richtext.facet#mention", did }
            : { $type: "app.bsky.richtext.facet#link", uri: token },
        ],
      });
    }
    return facets;
  });
