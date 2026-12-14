import type { ShopifyOptions } from "@delulu/core/domain/article";
import { escapeHtml } from "@delulu/core/domain/content-renderer";
import { Effect, Schema } from "effect";
import {
  type ArticleDestination,
  type DestinationConnection,
  type DestinationContent,
  type DestinationPublishInput,
  type DestinationVerifyInput,
  providerDetail,
  publicUrl,
} from "./article-destination";
import { matchesArticleHtml } from "./article-verification";
import { type CmsHttp, CmsRequestError } from "./cms-http";
import { bytesToHex, hmacSha256, timingSafeEqual } from "./crypto";

/** Pinned Admin GraphQL API version. Review release notes before moving it. */
export const shopifyApiVersion = "2026-10";
/** `write_content` covers blogs and articles; Shopify implies read access. */
export const shopifyScopes = "write_content";
const contentScopes = new Set(["write_content", "write_online_store_pages"]);
const refreshMarginMs = 5 * 60 * 1000;

export interface ShopifyAppConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
}

export const ShopifyCredential = Schema.Struct({
  accessToken: Schema.String,
  refreshToken: Schema.NullOr(Schema.String),
  /** Epoch milliseconds; null for a non-expiring token. */
  expiresAt: Schema.NullOr(Schema.Number),
  refreshExpiresAt: Schema.NullOr(Schema.Number),
});
export type ShopifyCredential = typeof ShopifyCredential.Type;
export const ShopifySettings = Schema.Struct({
  blogId: Schema.String,
  blogTitle: Schema.String,
  authorName: Schema.String,
});
const TokenResponse = Schema.Struct({
  access_token: Schema.String.check(Schema.isMinLength(1)),
  scope: Schema.String,
  expires_in: Schema.optional(Schema.Number),
  refresh_token: Schema.optional(Schema.String),
  refresh_token_expires_in: Schema.optional(Schema.Number),
});
const GraphqlEnvelope = Schema.Struct({
  data: Schema.optional(Schema.NullOr(Schema.Unknown)),
  errors: Schema.optional(
    Schema.Array(
      Schema.Struct({
        message: Schema.optional(Schema.String),
        extensions: Schema.optional(
          Schema.Struct({ code: Schema.optional(Schema.String) })
        ),
      })
    )
  ),
});
const UserErrors = Schema.Array(
  Schema.Struct({ message: Schema.optional(Schema.String) })
);
const ArticleFields =
  "id title body isPublished handle blog { id handle } author { name }";
const Article = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  body: Schema.String,
  isPublished: Schema.Boolean,
  handle: Schema.String,
  blog: Schema.Struct({ id: Schema.String, handle: Schema.String }),
});
const VerificationArticle = Schema.Struct({
  ...Article.fields,
  author: Schema.optional(
    Schema.NullOr(Schema.Struct({ name: Schema.String }))
  ),
  summary: Schema.optional(Schema.NullOr(Schema.String)),
  tags: Schema.optional(Schema.Array(Schema.String)),
  image: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        url: Schema.String,
        altText: Schema.NullOr(Schema.String),
      })
    )
  ),
});
const MutationPayload = Schema.Struct({
  article: Schema.NullOr(Article),
  userErrors: UserErrors,
});
const articleGidPattern = /^gid:\/\/shopify\/Article\/[1-9]\d*$/;
const numericIdPattern = /^[1-9]\d*$/;
const blogGidPattern = /^gid:\/\/shopify\/Blog\/[1-9]\d*$/;

const credentialFrom = (
  token: typeof TokenResponse.Type,
  now: number
): ShopifyCredential => ({
  accessToken: token.access_token,
  refreshToken: token.refresh_token ?? null,
  expiresAt:
    token.expires_in === undefined ? null : now + token.expires_in * 1000,
  refreshExpiresAt:
    token.refresh_token_expires_in === undefined
      ? null
      : now + token.refresh_token_expires_in * 1000,
});

const rejected = (message: string) =>
  new CmsRequestError({ message, outcome: "rejected" });
const unconfirmed = () =>
  new CmsRequestError({
    message: "Shopify returned an unconfirmed article receipt",
    outcome: "unknown",
  });

export const shopifyAuthorizeUrl = (
  config: ShopifyAppConfig,
  shop: string,
  state: string
): string => {
  const url = new URL(`https://${shop}/admin/oauth/authorize`);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("scope", shopifyScopes);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("state", state);
  return url.href;
};

/** Verifies the callback HMAC over every other parameter, sorted, with the app secret. */
export const verifyShopifyCallback = async (
  clientSecret: string,
  query: URLSearchParams
): Promise<boolean> => {
  const hmac = query.get("hmac");
  if (!hmac || query.getAll("hmac").length !== 1) {
    return false;
  }
  const message = new URLSearchParams(
    [...query.entries()]
      .filter(([key]) => key !== "hmac" && key !== "signature")
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  ).toString();
  const expected = bytesToHex(await hmacSha256(clientSecret, message));
  return timingSafeEqual(expected, hmac.toLowerCase());
};

const tokenRequest = (
  http: CmsHttp["Service"],
  shop: string,
  form: Record<string, string>,
  now: number
) =>
  http
    .request({
      url: `https://${shop}/admin/oauth/access_token`,
      method: "POST",
      form,
    })
    .pipe(
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(TokenResponse)(value)
      ),
      Effect.mapError(() =>
        rejected(
          "Shopify authorization could not be completed. Reconnect the store."
        )
      ),
      Effect.map((token) => ({ token, credential: credentialFrom(token, now) }))
    );

export const exchangeShopifyCode = Effect.fn("Shopify.exchangeCode")(function* (
  http: CmsHttp["Service"],
  config: ShopifyAppConfig,
  shop: string,
  code: string,
  now: number
) {
  const { token, credential } = yield* tokenRequest(
    http,
    shop,
    {
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      expiring: "1",
    },
    now
  );
  const granted = token.scope.split(",").map((scope) => scope.trim());
  return {
    credential,
    canPublish: granted.some((scope) => contentScopes.has(scope)),
  };
});

export const shopifyNeedsRefresh = (
  credential: ShopifyCredential,
  now: number
): boolean =>
  credential.expiresAt !== null &&
  credential.expiresAt - refreshMarginMs <= now;

/** Rotates an expiring offline token. Shopify issues a new refresh token on every refresh. */
export const refreshShopifyToken = Effect.fn("Shopify.refreshToken")(function* (
  http: CmsHttp["Service"],
  config: ShopifyAppConfig,
  shop: string,
  credential: ShopifyCredential,
  now: number
) {
  if (
    !credential.refreshToken ||
    (credential.refreshExpiresAt !== null && credential.refreshExpiresAt <= now)
  ) {
    return yield* rejected(
      "The Shopify authorization expired. Reconnect the store."
    );
  }
  return (yield* tokenRequest(
    http,
    shop,
    {
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: "refresh_token",
      refresh_token: credential.refreshToken,
    },
    now
  )).credential;
});

const decodeCredential = (value: string) =>
  Effect.try({
    try: () => Schema.decodeUnknownSync(ShopifyCredential)(JSON.parse(value)),
    catch: () => rejected("Reconnect the Shopify store"),
  });

/**
 * Runs one Admin GraphQL operation. Top-level errors without data mean the
 * operation was not executed; partial data on a mutation is uncertain.
 */
const graphql = (
  http: CmsHttp["Service"],
  shop: string,
  accessToken: string,
  kind: "query" | "mutation",
  query: string,
  variables: Record<string, unknown>
) =>
  http
    .request({
      url: `https://${shop}/admin/api/${shopifyApiVersion}/graphql.json`,
      method: "POST",
      headers: { "x-shopify-access-token": accessToken },
      json: { query, variables },
    })
    .pipe(
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(GraphqlEnvelope)(value).pipe(
          Effect.mapError(() =>
            kind === "mutation"
              ? unconfirmed()
              : rejected("Shopify returned an invalid response")
          )
        )
      ),
      Effect.flatMap((envelope) => {
        if (!envelope.errors?.length) {
          return envelope.data === undefined || envelope.data === null
            ? Effect.fail(
                kind === "mutation"
                  ? unconfirmed()
                  : rejected("Shopify returned an invalid response")
              )
            : Effect.succeed(envelope.data);
        }
        if (
          kind === "mutation" &&
          envelope.data !== undefined &&
          envelope.data !== null
        ) {
          return Effect.fail(unconfirmed());
        }
        const throttled = envelope.errors.some(
          (error) => error.extensions?.code === "THROTTLED"
        );
        return Effect.fail(
          rejected(
            throttled
              ? "Shopify rate limit reached. Try again shortly."
              : "Shopify rejected the request. Check the store's permissions and settings."
          )
        );
      })
    );

const ShopResponse = Schema.Struct({
  shop: Schema.Struct({
    name: Schema.String,
    primaryDomain: Schema.Struct({ url: Schema.String }),
  }),
});
export const shopifyShop = (
  http: CmsHttp["Service"],
  shop: string,
  accessToken: string
) =>
  graphql(
    http,
    shop,
    accessToken,
    "query",
    "query DeluluShop { shop { name primaryDomain { url } } }",
    {}
  ).pipe(
    Effect.flatMap((data) => Schema.decodeUnknownEffect(ShopResponse)(data)),
    Effect.mapError(() => rejected("Shopify returned an invalid response")),
    Effect.map(({ shop: value }) => ({
      name: value.name,
      siteUrl: publicUrl(value.primaryDomain.url) ?? `https://${shop}`,
    }))
  );

const Blogs = Schema.Struct({
  blogs: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({ id: Schema.String, title: Schema.String })
    ),
  }),
});
export const shopifyBlogs = (
  http: CmsHttp["Service"],
  shop: string,
  accessToken: string
) =>
  graphql(
    http,
    shop,
    accessToken,
    "query",
    "query DeluluBlogs { blogs(first: 100, sortKey: TITLE) { nodes { id title } } }",
    {}
  ).pipe(
    Effect.flatMap((data) => Schema.decodeUnknownEffect(Blogs)(data)),
    Effect.mapError(() => rejected("Shopify returned an invalid response")),
    Effect.map((data) =>
      data.blogs.nodes.map((blog) => ({ id: blog.id, name: blog.title }))
    )
  );

const Blog = Schema.Struct({
  blog: Schema.NullOr(
    Schema.Struct({ id: Schema.String, title: Schema.String })
  ),
});
export const shopifyBlog = (
  http: CmsHttp["Service"],
  shop: string,
  accessToken: string,
  blogId: string
) =>
  blogGidPattern.test(blogId)
    ? graphql(
        http,
        shop,
        accessToken,
        "query",
        "query DeluluBlog($id: ID!) { blog(id: $id) { id title } }",
        { id: blogId }
      ).pipe(
        Effect.flatMap((data) => Schema.decodeUnknownEffect(Blog)(data)),
        Effect.mapError(() => rejected("Shopify returned an invalid response")),
        Effect.map((data) => data.blog)
      )
    : Effect.succeed(null);

const articleInput = (
  content: DestinationContent,
  options: typeof ShopifyOptions.Type,
  settings: typeof ShopifySettings.Type
) => ({
  title: content.title,
  body: content.html,
  summary:
    content.summary === undefined || content.summary === ""
      ? null
      : `<p>${escapeHtml(content.summary)}</p>`,
  author: { name: options.authorName ?? settings.authorName },
  isPublished: options.status === "published",
  ...(options.handle === undefined ? {} : { handle: options.handle }),
  ...(options.tags === undefined ? {} : { tags: options.tags }),
  ...(content.featuredImage === null
    ? {}
    : {
        image: {
          url: content.featuredImage.url,
          ...(content.featuredImage.altText === undefined
            ? {}
            : { altText: content.featuredImage.altText }),
        },
      }),
});

const settingsOf = (connection: DestinationConnection) =>
  Schema.decodeUnknownEffect(ShopifySettings)(connection.settings).pipe(
    Effect.mapError(() =>
      rejected("Choose a Shopify blog and author before publishing")
    )
  );
const shopOf = (connection: DestinationConnection) =>
  connection.siteId
    ? Effect.succeed(connection.siteId)
    : Effect.fail(rejected("Reconnect the Shopify store"));
const articleUrl = (
  connection: DestinationConnection,
  article: typeof Article.Type
) =>
  article.isPublished
    ? publicUrl(
        connection.siteUrl,
        "blogs",
        article.blog.handle,
        article.handle
      )
    : null;
const asShopifyOptions = (options: unknown) =>
  (options as { provider?: string }).provider === "shopify"
    ? Effect.succeed(options as typeof ShopifyOptions.Type)
    : Effect.fail(rejected("These options are not for a Shopify store"));

export const makeShopifyDestination = (
  http: CmsHttp["Service"]
): ArticleDestination => ({
  label: "Shopify",
  remoteIdHint: "Shopify article ID",
  normalizeRemoteId: (value) => {
    const trimmed = value.trim();
    if (articleGidPattern.test(trimmed)) {
      return trimmed;
    }
    return numericIdPattern.test(trimmed)
      ? `gid://shopify/Article/${trimmed}`
      : null;
  },
  validate: (content) =>
    content.title.length > 255
      ? "Shopify article titles are limited to 255 characters"
      : null,
  publish: Effect.fnUntraced(function* (input: DestinationPublishInput) {
    const options = yield* asShopifyOptions(input.options);
    const settings = yield* settingsOf(input.connection);
    const shop = yield* shopOf(input.connection);
    const credential = yield* decodeCredential(input.connection.credential);
    const article = articleInput(input.content, options, settings);
    yield* input.beforeWrite;
    const data =
      input.operation === "update"
        ? yield* graphql(
            http,
            shop,
            credential.accessToken,
            "mutation",
            `mutation DeluluArticleUpdate($id: ID!, $article: ArticleUpdateInput!) { articleUpdate(id: $id, article: $article) { article { ${ArticleFields} } userErrors { code field message } } }`,
            { id: input.remoteId, article }
          )
        : yield* graphql(
            http,
            shop,
            credential.accessToken,
            "mutation",
            `mutation DeluluArticleCreate($article: ArticleCreateInput!) { articleCreate(article: $article) { article { ${ArticleFields} } userErrors { code field message } } }`,
            { article: { ...article, blogId: settings.blogId } }
          );
    const payload = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        result: MutationPayload,
      })
    )({
      result:
        (data as Record<string, unknown>)[
          input.operation === "update" ? "articleUpdate" : "articleCreate"
        ] ?? null,
    }).pipe(Effect.mapError(unconfirmed));
    if (payload.result.userErrors.length > 0) {
      return yield* rejected(
        `Shopify rejected the article.${providerDetail(payload.result.userErrors[0]?.message)}`
      );
    }
    const remote = payload.result.article;
    if (
      !(remote && articleGidPattern.test(remote.id)) ||
      remote.blog.id !== settings.blogId
    ) {
      return yield* unconfirmed();
    }
    return {
      remoteId: remote.id,
      remoteUrl: articleUrl(input.connection, remote),
      remoteLiveId: null,
      statusMatches: remote.isPublished === (options.status === "published"),
    };
  }),
  verify: Effect.fnUntraced(function* (input: DestinationVerifyInput) {
    const settings = yield* settingsOf(input.connection);
    const options = yield* asShopifyOptions(input.options);
    const shop = yield* shopOf(input.connection);
    const credential = yield* decodeCredential(input.connection.credential);
    const data = yield* graphql(
      http,
      shop,
      credential.accessToken,
      "query",
      `query DeluluArticle($id: ID!) { article(id: $id) { ${ArticleFields} summary tags image { url altText } } }`,
      { id: input.remoteId }
    );
    const remote = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ article: Schema.NullOr(VerificationArticle) })
    )(data).pipe(
      Effect.mapError(() => rejected("Shopify returned an invalid response"))
    );
    if (!remote.article || remote.article.blog.id !== settings.blogId) {
      return { matches: false, remoteUrl: null, remoteLiveId: null };
    }
    const wanted = articleInput(input.content, options, settings);
    const item = remote.article;
    const tags = new Set(item.tags);
    return {
      matches:
        item.id === input.remoteId &&
        item.title === wanted.title &&
        matchesArticleHtml(wanted.body, item.body) &&
        (wanted.summary === null
          ? item.summary === null || item.summary === ""
          : matchesArticleHtml(wanted.summary, item.summary)) &&
        item.author?.name === wanted.author.name &&
        (wanted.handle === undefined || wanted.handle === item.handle) &&
        (wanted.tags === undefined ||
          (item.tags !== undefined &&
            tags.size === new Set(wanted.tags).size &&
            wanted.tags.every((tag) => tags.has(tag)))) &&
        (!wanted.image ||
          (item.image?.url === wanted.image.url &&
            (wanted.image.altText === undefined ||
              item.image.altText === wanted.image.altText))) &&
        item.isPublished === wanted.isPublished,
      remoteUrl: articleUrl(input.connection, remote.article),
      remoteLiveId: null,
    };
  }),
});
