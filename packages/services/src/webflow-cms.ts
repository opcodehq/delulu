import type { WebflowOptions } from "@delulu/core/domain/article";
import { escapeHtml } from "@delulu/core/domain/content-renderer";
import { Effect, Schema } from "effect";
import {
  type ArticleDestination,
  type DestinationConnection,
  type DestinationContent,
  type DestinationPublishInput,
  type DestinationVerifyInput,
  publicUrl,
  slugify,
} from "./article-destination";
import { matchesArticleHtml } from "./article-verification";
import { type CmsHttp, CmsRequestError } from "./cms-http";

const api = "https://api.webflow.com";
export const webflowScopes = "cms:read cms:write sites:read";

export interface WebflowAppConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
}

const MappedField = Schema.Struct({ slug: Schema.String, type: Schema.String });
/** Explicit collection field mapping. `name` and `slug` are Webflow's built-in title and slug fields. */
export const WebflowSettings = Schema.Struct({
  collectionId: Schema.String,
  collectionName: Schema.String,
  collectionSlug: Schema.String,
  body: Schema.String,
  summary: Schema.optional(MappedField),
  image: Schema.optional(Schema.String),
});
export type WebflowSettings = typeof WebflowSettings.Type;
const Token = Schema.Struct({
  access_token: Schema.String.check(Schema.isMinLength(1)),
});
const Site = Schema.Struct({
  id: Schema.String,
  displayName: Schema.optional(Schema.String),
  shortName: Schema.optional(Schema.String),
  customDomains: Schema.optional(
    Schema.Array(Schema.Struct({ url: Schema.optional(Schema.String) }))
  ),
});
const Field = Schema.Struct({
  slug: Schema.optional(Schema.String),
  displayName: Schema.String,
  type: Schema.String,
  isRequired: Schema.Boolean,
});
const Collection = Schema.Struct({
  id: Schema.String,
  displayName: Schema.optional(Schema.String),
  slug: Schema.optional(Schema.String),
});
const CollectionDetail = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  slug: Schema.optional(Schema.String),
  fields: Schema.Array(Field),
});
const itemIdPattern = /^[0-9a-f]{24}$/;
const Item = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(itemIdPattern)),
  isArchived: Schema.optional(Schema.Boolean),
  isDraft: Schema.optional(Schema.Boolean),
  lastPublished: Schema.optional(Schema.NullOr(Schema.String)),
  fieldData: Schema.Record(Schema.String, Schema.Unknown),
});
const matchesState = (item: typeof Item.Type, live: boolean) =>
  item.isArchived !== true &&
  item.isDraft === !live &&
  (!live || Boolean(item.lastPublished));
const builtInFields = new Set(["name", "slug"]);

const rejected = (message: string) =>
  new CmsRequestError({ message, outcome: "rejected" });
const unconfirmed = () =>
  new CmsRequestError({
    message: "Webflow returned an unconfirmed item receipt",
    outcome: "unknown",
  });
const invalidResponse = () => rejected("Webflow returned an invalid response");
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export const webflowAuthorizeUrl = (
  config: WebflowAppConfig,
  state: string
): string => {
  const url = new URL("https://webflow.com/oauth/authorize");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("scope", webflowScopes);
  url.searchParams.set("state", state);
  return url.href;
};

export const exchangeWebflowCode = (
  http: CmsHttp["Service"],
  config: WebflowAppConfig,
  code: string
) =>
  http
    .request({
      url: `${api}/oauth/access_token`,
      method: "POST",
      form: {
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: config.redirectUri,
      },
    })
    .pipe(
      Effect.flatMap((value) => Schema.decodeUnknownEffect(Token)(value)),
      Effect.mapError(() =>
        rejected(
          "Webflow authorization could not be completed. Start a new connection."
        )
      ),
      Effect.map((token) => token.access_token)
    );

const siteUrl = (site: typeof Site.Type) => {
  const domain = site.customDomains?.find((entry) => entry.url)?.url;
  return (
    (domain && publicUrl(`https://${domain}`)) ??
    (site.shortName && publicUrl(`https://${site.shortName}.webflow.io`)) ??
    "https://webflow.com/dashboard"
  );
};

export const webflowSites = (http: CmsHttp["Service"], token: string) =>
  http
    .request({ url: `${api}/v2/sites`, method: "GET", headers: bearer(token) })
    .pipe(
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(
          Schema.Struct({ sites: Schema.Array(Site) })
        )(value)
      ),
      Effect.mapError(invalidResponse),
      Effect.map((value) =>
        value.sites.map((site) => ({
          id: site.id,
          name: site.displayName || site.shortName || site.id,
          siteUrl: siteUrl(site),
        }))
      )
    );

export const webflowCollections = (
  http: CmsHttp["Service"],
  token: string,
  siteId: string
) =>
  http
    .request({
      url: `${api}/v2/sites/${encodeURIComponent(siteId)}/collections`,
      method: "GET",
      headers: bearer(token),
    })
    .pipe(
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(
          Schema.Struct({ collections: Schema.Array(Collection) })
        )(value)
      ),
      Effect.mapError(invalidResponse),
      Effect.map((value) =>
        value.collections.map((collection) => ({
          id: collection.id,
          name: collection.displayName || collection.slug || collection.id,
        }))
      )
    );

export const webflowCollection = (
  http: CmsHttp["Service"],
  token: string,
  collectionId: string
) =>
  http
    .request({
      url: `${api}/v2/collections/${encodeURIComponent(collectionId)}`,
      method: "GET",
      headers: bearer(token),
    })
    .pipe(
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(CollectionDetail)(value)
      ),
      Effect.mapError(invalidResponse),
      Effect.map((collection) => ({
        id: collection.id,
        name: collection.displayName,
        slug: collection.slug ?? "",
        fields: collection.fields
          .filter((field) => field.slug)
          .map((field) => ({
            slug: field.slug!,
            name: field.displayName,
            type: field.type,
            required: field.isRequired,
          })),
      }))
    );

/**
 * Validates an explicit field mapping against the collection schema. Returns
 * the settings to store, or a message explaining what cannot be mapped.
 */
export const mapWebflowFields = (
  collection: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly fields: readonly {
      readonly slug: string;
      readonly type: string;
      readonly required: boolean;
    }[];
  },
  input: {
    readonly bodyField: string;
    readonly summaryField?: string | undefined;
    readonly imageField?: string | undefined;
  }
): WebflowSettings | string => {
  const field = (slug: string) =>
    collection.fields.find((candidate) => candidate.slug === slug);
  const body = field(input.bodyField);
  if (body?.type !== "RichText") {
    return "Map the article body to a rich text field";
  }
  const summary =
    input.summaryField === undefined ? undefined : field(input.summaryField);
  if (
    input.summaryField !== undefined &&
    summary?.type !== "PlainText" &&
    summary?.type !== "RichText"
  ) {
    return "Map the summary to a plain or rich text field";
  }
  const image =
    input.imageField === undefined ? undefined : field(input.imageField);
  if (input.imageField !== undefined && image?.type !== "Image") {
    return "Map the featured image to an image field";
  }
  const targets = [
    input.bodyField,
    input.summaryField,
    input.imageField,
  ].filter((value): value is string => value !== undefined);
  const mapped = new Set(targets);
  if (mapped.size !== targets.length) {
    return "Map each article field to a different collection field";
  }
  const unmapped = collection.fields.find(
    (candidate) =>
      candidate.required &&
      !builtInFields.has(candidate.slug) &&
      !mapped.has(candidate.slug)
  );
  if (unmapped) {
    return `The required collection field “${unmapped.slug}” has no article equivalent`;
  }
  return {
    collectionId: collection.id,
    collectionName: collection.name,
    collectionSlug: collection.slug,
    body: input.bodyField,
    ...(summary ? { summary: { slug: summary.slug, type: summary.type } } : {}),
    ...(image ? { image: image.slug } : {}),
  };
};

const settingsOf = (connection: DestinationConnection) =>
  Schema.decodeUnknownEffect(WebflowSettings)(connection.settings).pipe(
    Effect.mapError(() =>
      rejected(
        "Choose a Webflow collection and field mapping before publishing"
      )
    )
  );
const asWebflowOptions = (options: unknown) =>
  (options as { provider?: string }).provider === "webflow"
    ? Effect.succeed(options as typeof WebflowOptions.Type)
    : Effect.fail(rejected("These options are not for a Webflow site"));

const fieldData = (
  content: DestinationContent,
  options: typeof WebflowOptions.Type,
  settings: WebflowSettings
) => ({
  name: content.title,
  slug: options.slug ?? slugify(content.title),
  [settings.body]: content.html,
  ...(settings.summary && content.summary
    ? {
        [settings.summary.slug]:
          settings.summary.type === "RichText"
            ? `<p>${escapeHtml(content.summary)}</p>`
            : content.summary,
      }
    : {}),
  ...(settings.image && content.featuredImage
    ? {
        [settings.image]: {
          url: content.featuredImage.url,
          ...(content.featuredImage.altText === undefined
            ? {}
            : { alt: content.featuredImage.altText }),
        },
      }
    : {}),
});

function matchesItem(
  item: typeof Item.Type,
  wanted: ReturnType<typeof fieldData>,
  content: DestinationContent,
  settings: WebflowSettings,
  live: boolean
) {
  const remote = item.fieldData;
  const summary = settings.summary;
  const image = settings.image ? remote[settings.image] : undefined;
  const cover = content.featuredImage;
  return (
    remote.name === wanted.name &&
    remote.slug === wanted.slug &&
    matchesArticleHtml(content.html, remote[settings.body]) &&
    (!(summary && content.summary) ||
      (summary.type === "RichText"
        ? matchesArticleHtml(String(wanted[summary.slug]), remote[summary.slug])
        : remote[summary.slug] === wanted[summary.slug])) &&
    (!(settings.image && cover) ||
      (typeof image === "object" &&
        image !== null &&
        "url" in image &&
        image.url === cover.url &&
        (cover.altText === undefined ||
          ("alt" in image && image.alt === cover.altText)))) &&
    matchesState(item, live)
  );
}

const itemUrl = (
  connection: DestinationConnection,
  settings: WebflowSettings,
  item: typeof Item.Type,
  published: boolean
) =>
  published &&
  settings.collectionSlug &&
  typeof item.fieldData.slug === "string"
    ? publicUrl(
        connection.siteUrl,
        settings.collectionSlug,
        item.fieldData.slug
      )
    : null;

export const makeWebflowDestination = (
  http: CmsHttp["Service"]
): ArticleDestination => ({
  label: "Webflow",
  remoteIdHint: "Webflow item ID",
  normalizeRemoteId: (value) => {
    const trimmed = value.trim().toLowerCase();
    return itemIdPattern.test(trimmed) ? trimmed : null;
  },
  validate: (content) => {
    if (content.title.length > 256) {
      return "Webflow item names are limited to 256 characters";
    }
    if (content.document.blocks.some((block) => block.type === "code")) {
      return "Webflow rich text fields do not accept code blocks. Remove code blocks before publishing.";
    }
    return null;
  },
  publish: Effect.fnUntraced(function* (input: DestinationPublishInput) {
    const options = yield* asWebflowOptions(input.options);
    const settings = yield* settingsOf(input.connection);
    const live = options.status === "published";
    const collection = `${api}/v2/collections/${encodeURIComponent(settings.collectionId)}/items`;
    const data = fieldData(input.content, options, settings);
    const headers = bearer(input.connection.credential);
    yield* input.beforeWrite;
    const item =
      input.operation === "update"
        ? yield* http
            .request({
              url: `${collection}${live ? "/live" : ""}?skipInvalidFiles=false`,
              method: "PATCH",
              headers,
              json: {
                items: [
                  { id: input.remoteId, isDraft: !live, fieldData: data },
                ],
              },
            })
            .pipe(
              Effect.flatMap((value) =>
                Schema.decodeUnknownEffect(
                  Schema.Struct({ items: Schema.Array(Item) })
                )(value).pipe(Effect.mapError(unconfirmed))
              ),
              Effect.flatMap((value) =>
                value.items.length === 1
                  ? Effect.succeed(value.items[0]!)
                  : Effect.fail(unconfirmed())
              )
            )
        : yield* http
            .request({
              url: `${collection}${live ? "/live" : ""}?skipInvalidFiles=false`,
              method: "POST",
              headers,
              json: { isArchived: false, isDraft: !live, fieldData: data },
            })
            .pipe(
              Effect.flatMap((value) =>
                Schema.decodeUnknownEffect(Item)(value).pipe(
                  Effect.mapError(unconfirmed)
                )
              )
            );
    return {
      remoteId: item.id,
      remoteUrl: itemUrl(input.connection, settings, item, live),
      remoteLiveId: null,
      statusMatches: matchesItem(item, data, input.content, settings, live),
    };
  }),
  verify: Effect.fnUntraced(function* (input: DestinationVerifyInput) {
    const options = yield* asWebflowOptions(input.options);
    const settings = yield* settingsOf(input.connection);
    const live = options.status === "published";
    const item = yield* http
      .request({
        url: `${api}/v2/collections/${encodeURIComponent(settings.collectionId)}/items/${encodeURIComponent(input.remoteId)}${live ? "/live" : ""}`,
        method: "GET",
        headers: bearer(input.connection.credential),
      })
      .pipe(
        Effect.flatMap((value) => Schema.decodeUnknownEffect(Item)(value)),
        Effect.mapError(invalidResponse)
      );
    const wanted = fieldData(input.content, options, settings);
    return {
      matches:
        item.id === input.remoteId &&
        matchesItem(item, wanted, input.content, settings, live),
      remoteUrl: itemUrl(input.connection, settings, item, live),
      remoteLiveId: null,
    };
  }),
});
