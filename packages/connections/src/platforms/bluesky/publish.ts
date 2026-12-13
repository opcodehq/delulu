import { blueskyLanguageIssue } from "@delulu/core/publishing/bluesky";
import { Effect } from "effect";
import {
  ambiguousPublish,
  apiError,
  fromUnknownCreate,
  invalidMedia,
  profileNotFound,
  publishRejected,
} from "../../errors";
import { publishSegments } from "../../segment-checkpoints";
import { ConnectionStore } from "../../services/connection-store";
import type { PlatformPublisher } from "../../types";
import { type BlueskyReceipt, isBlueskyReceipt, validDid } from "./checkpoint";
import { PROVIDER } from "./constants";
import { postFacets } from "./facets";
import { mediaEmbed } from "./media";
import { blueskyRules } from "./rules";
import { openSession } from "./transport";

export const blueskyPublisher: PlatformPublisher = {
  id: "BLUESKY",
  checkpointsSegments: true,
  publish: (ctx) =>
    Effect.gen(function* () {
      const store = yield* ConnectionStore;
      const profile = yield* store.getSocialProviderWithDecryptedTokens(
        ctx.socialProviderId
      );
      const token = profile?.accessToken;
      const did = profile?.profileId;
      if (!(token && did && validDid.test(did))) {
        return yield* profileNotFound(PROVIDER);
      }
      const {
        providerState: state = {},
        persistProviderState: save,
        content,
      } = ctx;
      const segments = [...content.content].sort((a, b) => a.order - b.order);
      if (!segments.length) {
        return yield* invalidMedia(PROVIDER, "No posts");
      }
      if (
        content.providerSettings?.type === "BLUESKY" &&
        content.providerSettings.settings.replyDisabled
      ) {
        return yield* publishRejected(
          PROVIDER,
          "Reply restrictions cannot be applied to this post"
        );
      }
      const languages =
        content.providerSettings?.type === "BLUESKY"
          ? content.providerSettings.settings.languages
          : undefined;
      const issue = blueskyLanguageIssue(languages);
      if (issue) {
        return yield* publishRejected(PROVIDER, issue);
      }
      const langs = languages
        ? Intl.getCanonicalLocales([...languages])
        : undefined;
      for (const segment of segments) {
        const check = blueskyRules.validate(segment);
        if (!check.valid) {
          return yield* invalidMedia(PROVIDER, check.errors.join(". "));
        }
      }
      if (
        state.blueskyCreating !== undefined ||
        (Object.keys(state).length && !Array.isArray(state.blueskyReceipts))
      ) {
        return yield* ambiguousPublish(PROVIDER);
      }
      const session = yield* openSession(
        store,
        ctx.socialProviderId,
        did,
        token
      );
      const receipts = yield* publishSegments({
        provider: PROVIDER,
        segments,
        stored: state.blueskyReceipts,
        isReceipt: (value): value is BlueskyReceipt =>
          isBlueskyReceipt(value, did),
        persist: save
          ? (blueskyReceipts) => save({ blueskyReceipts })
          : undefined,
        publish: (segment, previous) =>
          Effect.gen(function* () {
            const facets = yield* postFacets(segment.text);
            const embed = yield* mediaEmbed(segment.media, session);
            const record = {
              $type: "app.bsky.feed.post",
              text: segment.text,
              ...(langs ? { langs } : {}),
              createdAt: new Date().toISOString(),
              ...(facets.length ? { facets } : {}),
              ...(embed ? { embed } : {}),
              ...(previous.length
                ? { reply: { root: previous[0], parent: previous.at(-1) } }
                : {}),
            };
            // A crash after dispatch must not turn the prior receipt into permission to resend.
            if (save) {
              yield* Effect.tryPromise({
                try: () =>
                  save({
                    blueskyCreating: true,
                    blueskyReceipts: [...previous],
                  }),
                catch: () => ambiguousPublish(PROVIDER),
              });
            }
            const data = yield* Effect.tryPromise({
              try: async () => {
                const response = await session.fetchHandler(
                  "/xrpc/com.atproto.repo.createRecord",
                  {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({
                      repo: did,
                      collection: "app.bsky.feed.post",
                      record,
                    }),
                    signal: AbortSignal.timeout(30_000),
                  }
                );
                if (!response.ok) {
                  await response.body?.cancel();
                  throw apiError(PROVIDER, response.status);
                }
                return response.json();
              },
              catch: (error) => fromUnknownCreate(PROVIDER, error),
            });
            if (!isBlueskyReceipt(data, did)) {
              return yield* ambiguousPublish(PROVIDER);
            }
            return { uri: data.uri, cid: data.cid };
          }),
      });
      const root = receipts[0];
      return {
        platformPostId: root.uri,
        platformPostUrl: `https://bsky.app/profile/${did}/post/${root.uri.split("/").at(-1)}`,
        platformId: ctx.socialProviderId,
        postId: content.postId,
        postedAt: new Date(),
      };
    }),
};
