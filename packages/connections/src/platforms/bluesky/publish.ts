import {
  blueskyCardIssue,
  blueskyLanguageIssue,
} from "@delulu/core/publishing/bluesky";
import { blueskyReference } from "@delulu/core/publishing/post";
import { Effect } from "effect";
import {
  ambiguousPublish,
  apiError,
  fromUnknownCreate,
  fromUnknownHttp,
  invalidMedia,
  profileNotFound,
  publishRejected,
} from "../../errors";
import { savePublishProgress } from "../../publish-progress";
import { publishSegments } from "../../segment-checkpoints";
import { ConnectionStore } from "../../services/connection-store";
import type { PlatformPublisher } from "../../types";
import {
  type BlueskyReceipt,
  blueskyCheckpoint,
  blueskyPublication,
  blueskyTargetSchema,
  isBlueskyReceipt,
  validDid,
} from "./checkpoint";
import { PROVIDER } from "./constants";
import { postFacets } from "./facets";
import { mediaEmbed } from "./media";
import { verifyBlueskyPost } from "./reference";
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
      if (
        !(token && did && validDid.test(did)) ||
        profile?._id !== ctx.socialProviderId ||
        profile.socialType !== "BLUESKY"
      ) {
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
      const target = content.providerSettings;
      if (
        content.socialProviderId !== ctx.socialProviderId ||
        (target &&
          (target.type !== "BLUESKY" ||
            target.socialProviderId !== ctx.socialProviderId))
      ) {
        return yield* publishRejected(PROVIDER, "Invalid Bluesky target");
      }
      const settings = target?.settings;
      if (settings?.replyDisabled) {
        return yield* publishRejected(
          PROVIDER,
          "Reply restrictions cannot be applied to this post"
        );
      }
      const reference = blueskyReference.safeParse(settings?.reference).data;
      if (settings?.reference !== undefined && !reference) {
        return yield* publishRejected(
          PROVIDER,
          "Invalid Bluesky post reference"
        );
      }
      const languages = settings?.languages;
      const card = settings?.card;
      const issue =
        blueskyLanguageIssue(languages) ??
        blueskyCardIssue(card, Boolean(segments[0].media.length));
      if (issue) {
        return yield* publishRejected(PROVIDER, issue);
      }
      const langs = languages
        ? Intl.getCanonicalLocales([...languages])
        : undefined;
      const blueskyTarget = blueskyTargetSchema.safeParse({
        postId: content.postId,
        connectionId: ctx.socialProviderId,
        profileId: did,
        segmentCount: segments.length,
      }).data;
      const saved = blueskyTarget && blueskyCheckpoint(state, blueskyTarget);
      if (!blueskyTarget || (Object.keys(state).length && !saved)) {
        return yield* ambiguousPublish(PROVIDER);
      }
      const accepted = saved?.blueskyTarget ? saved.blueskyReceipts.length : 0;
      for (const segment of segments.slice(accepted)) {
        const check = blueskyRules.validate(segment);
        if (!check.valid) {
          return yield* invalidMedia(PROVIDER, check.errors.join(". "));
        }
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
          ? (blueskyReceipts) => save({ blueskyTarget, blueskyReceipts })
          : undefined,
        publish: (segment, previous) =>
          Effect.gen(function* () {
            if (reference && !previous.length) {
              yield* Effect.tryPromise({
                try: () => verifyBlueskyPost(reference),
                catch: (error) => fromUnknownHttp(PROVIDER, error),
              });
            }
            const facets = yield* postFacets(segment.text);
            const media =
              card && !previous.length
                ? {
                    $type: "app.bsky.embed.external",
                    external: {
                      uri: card.uri,
                      title: card.title,
                      description: card.description ?? "",
                    },
                  }
                : yield* mediaEmbed(segment.media, session);
            const quote =
              reference?.kind === "quote" && !previous.length
                ? { $type: "app.bsky.embed.record", record: reference.post }
                : undefined;
            const embed =
              quote && media
                ? {
                    $type: "app.bsky.embed.recordWithMedia",
                    record: quote,
                    media,
                  }
                : (quote ?? media);
            const reply = reference?.kind === "reply" ? reference : undefined;
            const parent = previous.at(-1) ?? reply?.post;
            const root = reply?.root ?? previous[0];
            const record = {
              $type: "app.bsky.feed.post",
              text: segment.text,
              ...(langs ? { langs } : {}),
              createdAt: new Date().toISOString(),
              ...(facets.length ? { facets } : {}),
              ...(embed ? { embed } : {}),
              ...(parent && root ? { reply: { root, parent } } : {}),
            };
            // A crash after dispatch must not turn the prior receipt into permission to resend.
            yield* savePublishProgress(
              PROVIDER,
              save,
              {
                blueskyTarget,
                blueskyCreating: true,
                blueskyReceipts: [...previous],
              },
              did
            );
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
            if (
              !isBlueskyReceipt(data, did) ||
              previous.some((receipt) => receipt.uri === data.uri)
            ) {
              return yield* ambiguousPublish(PROVIDER);
            }
            return { uri: data.uri, cid: data.cid };
          }),
      });
      return {
        ...blueskyPublication(did, receipts[0]),
        platformId: ctx.socialProviderId,
        postId: content.postId,
        postedAt: new Date(),
      };
    }),
};
