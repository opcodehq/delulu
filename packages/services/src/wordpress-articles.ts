import type { WordPressOptions } from "@delulu/core/domain/article";
import { ContentUrl } from "@delulu/core/domain/content";
import { Effect, Schema } from "effect";
import type {
  ArticleDestination,
  DestinationPublishInput,
  DestinationVerifyInput,
} from "./article-destination";
import { CmsRequestError } from "./cms-http";
import type { WordPressHttp } from "./wordpress-http";

const fields = {
  slug: Schema.optional(Schema.String),
  author: Schema.optional(Schema.Number),
  featured_media: Schema.optional(Schema.Number),
  categories: Schema.optional(Schema.Array(Schema.Number)),
  tags: Schema.optional(Schema.Array(Schema.Number)),
};
const sameTerms = (
  wanted: readonly number[] | undefined,
  reported: readonly number[] | undefined
) => {
  if (wanted === undefined) {
    return true;
  }
  if (reported === undefined) {
    return false;
  }
  const ids = new Set(reported);
  return ids.size === new Set(wanted).size && wanted.every((id) => ids.has(id));
};
function matchesOptions(
  options: typeof WordPressOptions.Type,
  post: typeof Receipt.Type
) {
  return (
    post.status === options.status &&
    (options.slug === undefined || post.slug === options.slug) &&
    (options.authorId === undefined || post.author === options.authorId) &&
    (options.featuredMediaId === undefined ||
      post.featured_media === options.featuredMediaId) &&
    sameTerms(options.categories, post.categories) &&
    sameTerms(options.tags, post.tags)
  );
}
const Receipt = Schema.Struct({
  ...fields,
  id: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
  ),
  link: Schema.optional(ContentUrl),
  status: Schema.String,
});
const RemotePost = Schema.Struct({
  ...fields,
  id: Schema.Number,
  link: ContentUrl,
  title: Schema.Struct({ raw: Schema.String }),
  content: Schema.Struct({ raw: Schema.String }),
  excerpt: Schema.Struct({ raw: Schema.String }),
  status: Schema.String,
});
const remoteIdPattern = /^[1-9]\d*$/;

const wordpressOptions = (options: unknown) =>
  (options as { provider?: string }).provider === undefined
    ? Effect.succeed(options as typeof WordPressOptions.Type)
    : Effect.fail(
        new CmsRequestError({
          message: "These options are not for a WordPress site",
          outcome: "rejected",
        })
      );

export const makeWordPressDestination = (
  http: WordPressHttp["Service"]
): ArticleDestination => ({
  label: "WordPress",
  remoteIdHint: "numeric WordPress post ID",
  normalizeRemoteId: (value) => (remoteIdPattern.test(value) ? value : null),
  validate: () => null,
  publish: Effect.fnUntraced(function* (input: DestinationPublishInput) {
    const options = yield* wordpressOptions(input.options);
    const { authorId, featuredMediaId, ...postOptions } = options;
    yield* input.beforeWrite;
    const receipt = yield* http
      .request({
        siteUrl: input.connection.siteUrl,
        siteId: input.connection.siteId,
        authorization: input.connection.credential,
        method: "POST",
        path:
          input.operation === "update"
            ? `posts/${encodeURIComponent(input.remoteId!)}`
            : "posts",
        body: {
          title: input.content.title,
          content: input.content.html,
          excerpt: input.content.summary ?? "",
          ...postOptions,
          ...(authorId === undefined ? {} : { author: authorId }),
          ...(featuredMediaId === undefined
            ? {}
            : { featured_media: featuredMediaId }),
        },
      })
      .pipe(
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(Receipt)(value).pipe(
            Effect.mapError(
              () =>
                new CmsRequestError({
                  message:
                    "WordPress returned an unconfirmed publication receipt",
                  outcome: "unknown",
                })
            )
          )
        )
      );
    return {
      remoteId: String(receipt.id),
      remoteUrl: receipt.link ?? null,
      remoteLiveId: null,
      statusMatches: matchesOptions(options, receipt),
    };
  }),
  verify: Effect.fnUntraced(function* (input: DestinationVerifyInput) {
    const options = yield* wordpressOptions(input.options);
    const remote = yield* http
      .request({
        siteUrl: input.connection.siteUrl,
        siteId: input.connection.siteId,
        authorization: input.connection.credential,
        method: "GET",
        path: `posts/${encodeURIComponent(input.remoteId)}?context=edit`,
      })
      .pipe(
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(RemotePost)(value).pipe(
            Effect.mapError(
              () =>
                new CmsRequestError({
                  message: "WordPress returned an invalid response",
                  outcome: "rejected",
                })
            )
          )
        )
      );
    return {
      matches:
        String(remote.id) === input.remoteId &&
        remote.title.raw === input.content.title &&
        remote.content.raw === input.content.html &&
        remote.excerpt.raw === (input.content.summary ?? "") &&
        matchesOptions(options, remote),
      remoteUrl: remote.link,
      remoteLiveId: null,
    };
  }),
});
