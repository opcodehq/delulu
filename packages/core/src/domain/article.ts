import { Schema } from "effect";
import { wixGuidPattern, wixTermFields, wixTermIssue } from "../publishing/wix";
import { ArticleContent } from "./content";

const Key = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100));
const Version = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1)
);
export const ArticleSave = Schema.Struct({
  content: ArticleContent,
  expectedVersion: Version,
});
export const ArticleCreate = Schema.Struct({
  content: ArticleContent,
  idempotencyKey: Key,
});
const WordPressId = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
);
export const WordPressOptions = Schema.Struct({
  status: Schema.Literals(["draft", "publish", "private"]),
  slug: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  authorId: Schema.optional(WordPressId),
  featuredMediaId: Schema.optional(WordPressId),
  categories: Schema.optional(Schema.Array(WordPressId)),
  tags: Schema.optional(Schema.Array(WordPressId)),
});
export const CmsProvider = Schema.Literals([
  "wordpress_self_hosted",
  "wordpress_com",
  "shopify",
  "wix",
  "webflow",
]);
export type CmsProvider = typeof CmsProvider.Type;
/** Providers connected through an installation/authorization redirect. */
export const CmsAuthorizationProvider = Schema.Literals([
  "shopify",
  "wix",
  "webflow",
]);
export type CmsAuthorizationProvider = typeof CmsAuthorizationProvider.Type;
const Slug = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
);
const RemoteStatus = Schema.Literals(["draft", "published"]);
const FeaturedImage = Schema.Struct({
  mediaId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  altText: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
});
export const ShopifyOptions = Schema.Struct({
  provider: Schema.Literal("shopify"),
  status: RemoteStatus,
  handle: Schema.optional(Slug),
  authorName: Schema.optional(
    Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(255),
      Schema.isPattern(/\S/)
    )
  ),
  tags: Schema.optional(
    Schema.Array(
      Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(255),
        Schema.isPattern(/^[^,]+$/)
      )
    ).check(Schema.isMaxLength(250))
  ),
  featuredImage: Schema.optional(FeaturedImage),
});
const wixTerms = (limit: number) =>
  Schema.optional(
    Schema.Array(Schema.String.check(Schema.isPattern(wixGuidPattern))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(limit),
      Schema.makeFilter((ids) => wixTermIssue(ids, limit) ?? true)
    )
  );
export const WixOptions = Schema.Struct({
  categoryIds: wixTerms(wixTermFields[0].limit),
  tagIds: wixTerms(wixTermFields[1].limit),
  provider: Schema.Literal("wix"),
  status: RemoteStatus,
  slug: Schema.optional(Slug),
  featuredImage: Schema.optional(FeaturedImage),
});
export const WebflowOptions = Schema.Struct({
  provider: Schema.Literal("webflow"),
  status: RemoteStatus,
  slug: Schema.optional(Slug),
  featuredImage: Schema.optional(FeaturedImage),
});
/**
 * WordPress options predate the provider tag and stay untagged for stored selections.
 * Tagged members come first so a lenient decoder never strips a provider tag by
 * matching the untagged WordPress shape.
 */
export const ArticlePublicationOptions = Schema.Union([
  ShopifyOptions,
  WixOptions,
  WebflowOptions,
  WordPressOptions,
]);
export type ArticlePublicationOptions = typeof ArticlePublicationOptions.Type;
export const ArticlePublicationCommand = Schema.Struct({
  expectedVersion: Version,
  connectionId: Schema.String,
  operation: Schema.Literals(["create", "update"]),
  options: ArticlePublicationOptions,
  scheduledAt: Schema.optional(Schema.String),
  idempotencyKey: Key,
});
export const ArticlePublicationView = Schema.Struct({
  id: Schema.String,
  articleId: Schema.String,
  connectionId: Schema.String,
  revisionId: Schema.String,
  revisionNumber: Version,
  operation: Schema.Literals(["create", "update"]),
  options: ArticlePublicationOptions,
  status: Schema.Literals([
    "queued",
    "running",
    "succeeded",
    "failed",
    "unknown",
    "cancelled",
  ]),
  scheduledAt: Schema.String,
  remoteId: Schema.NullOr(Schema.String),
  remoteUrl: Schema.NullOr(Schema.String),
  /** Live/published identity where the provider keeps it separate from the editable identity. */
  remoteLiveId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type ArticlePublicationView = typeof ArticlePublicationView.Type;
export const ArticleView = Schema.Struct({
  id: Schema.String,
  workspaceId: Schema.String,
  draftVersion: Version,
  draftRevisionId: Schema.String,
  content: ArticleContent,
  publications: Schema.Array(ArticlePublicationView),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type ArticleView = typeof ArticleView.Type;
export const CmsConnectionView = Schema.Struct({
  id: Schema.String,
  workspaceId: Schema.String,
  provider: CmsProvider,
  name: Schema.String,
  siteUrl: Schema.String,
  canPublish: Schema.Boolean,
  /** Selected blog/author/collection, or null when the destination still needs setup. */
  destination: Schema.NullOr(Schema.String),
  ready: Schema.Boolean,
  connectedAt: Schema.String,
});
export type CmsConnectionView = typeof CmsConnectionView.Type;
export const WordPressConnect = Schema.Struct({
  siteUrl: Schema.String,
  username: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(100),
    Schema.isPattern(/^[^:\r\n]+$/)
  ),
  applicationPassword: Schema.String.check(
    Schema.isMinLength(8),
    Schema.isMaxLength(256)
  ),
  name: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(100),
    Schema.isPattern(/\S/)
  ),
});

const ProviderId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(200),
  Schema.isPattern(/^[A-Za-z0-9:/_.-]+$/)
);
const FieldSlug = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/)
);
export const CmsDestinationInput = Schema.Union([
  Schema.Struct({
    provider: Schema.Literal("shopify"),
    blogId: ProviderId,
    authorName: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(255),
      Schema.isPattern(/\S/)
    ),
  }),
  Schema.Struct({ provider: Schema.Literal("wix"), memberId: ProviderId }),
  Schema.Struct({
    provider: Schema.Literal("webflow"),
    collectionId: ProviderId,
    bodyField: FieldSlug,
    summaryField: Schema.optional(FieldSlug),
    imageField: Schema.optional(FieldSlug),
  }),
]);
export type CmsDestinationInput = typeof CmsDestinationInput.Type;
const Choice = Schema.Struct({ id: Schema.String, name: Schema.String });
const WixTermKind = Schema.Literals(["categories", "tags"]);
export const CmsChoicesQuery = Schema.Struct({
  collectionId: Schema.optional(Schema.String),
  wixTerms: Schema.optional(WixTermKind),
  offset: Schema.optional(
    Schema.NumberFromString.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(2_147_483_647)
    )
  ),
});
export type CmsChoicesQuery = typeof CmsChoicesQuery.Type;
export const WixTermPage = Schema.Struct({
  kind: WixTermKind,
  items: Schema.Array(Choice),
  offset: Schema.Int,
  nextOffset: Schema.NullOr(Schema.Int),
});
export type WixTermPage = typeof WixTermPage.Type;
export const CmsDestinationChoices = Schema.Union([
  Schema.Struct({
    provider: Schema.Literal("shopify"),
    blogs: Schema.Array(Choice),
  }),
  Schema.Struct({
    provider: Schema.Literal("wix"),
    members: Schema.Array(Choice),
    terms: Schema.optional(WixTermPage),
  }),
  Schema.Struct({
    provider: Schema.Literal("webflow"),
    collections: Schema.Array(Choice),
    fields: Schema.Array(
      Schema.Struct({
        slug: Schema.String,
        name: Schema.String,
        type: Schema.String,
        required: Schema.Boolean,
      })
    ),
  }),
]);
export type CmsDestinationChoices = typeof CmsDestinationChoices.Type;
export const CmsAuthorizationStart = Schema.Struct({
  shop: Schema.optional(Schema.String.check(Schema.isMaxLength(255))),
});
export const CmsAuthorizationCallback = Schema.Struct({
  /** The provider's raw callback query string. Shopify signs every parameter, so it is verified as received. */
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)),
  /** Completes a Webflow grant that covered several sites with the chosen site. */
  siteId: Schema.optional(ProviderId),
});
export const CmsAuthorizationResult = Schema.Struct({
  connection: Schema.NullOr(CmsConnectionView),
  /** Sites to choose from when one authorization covered several Webflow sites. */
  sites: Schema.Array(Choice),
});
