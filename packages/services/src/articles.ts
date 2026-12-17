import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ProviderUnavailableError,
  ValidationError,
} from "@delulu/contracts";
import {
  type AuthContext,
  rolePermissions,
  TokenCipher,
  type UserId,
} from "@delulu/core";
import {
  ArticleCreate,
  ArticlePublicationCommand,
  type ArticlePublicationOptions,
  type ArticlePublicationView,
  ArticleSave,
  type ArticleView,
  CmsAuthorizationCallback,
  type CmsAuthorizationProvider,
  CmsAuthorizationStart,
  type CmsChoicesQuery,
  type CmsConnectionView,
  type CmsDestinationChoices,
  CmsDestinationInput,
  type CmsProvider,
  WordPressConnect,
} from "@delulu/core/domain/article";
import { ArticleContent, ContentUrl } from "@delulu/core/domain/content";
import { renderArticleHtml } from "@delulu/core/domain/content-renderer";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type {
  ArticleDestination,
  DestinationConnection,
  DestinationContent,
} from "./article-destination";
import { CmsHttp, CmsRequestError, normalizeShopDomain } from "./cms-http";
import { EntitlementPolicy } from "./entitlements";
import { JobService } from "./jobs";
import { type ProductQuotaError, QuotaGuard } from "./quota";
import {
  exchangeShopifyCode,
  makeShopifyDestination,
  refreshShopifyToken,
  type ShopifyAppConfig,
  ShopifyCredential,
  ShopifySettings,
  shopifyAuthorizeUrl,
  shopifyBlog,
  shopifyBlogs,
  shopifyNeedsRefresh,
  shopifyShop,
  verifyShopifyCallback,
} from "./shopify-articles";
import {
  exchangeWebflowCode,
  makeWebflowDestination,
  mapWebflowFields,
  type WebflowAppConfig,
  WebflowSettings,
  webflowAuthorizeUrl,
  webflowCollection,
  webflowCollections,
  webflowSites,
} from "./webflow-cms";
import {
  makeWixDestination,
  verifyWixSignedInstance,
  type WixAppConfig,
  WixSettings,
  wixAccessToken,
  wixInstallUrl,
  wixInstance,
  wixMember,
  wixMembers,
  wixTermPage,
} from "./wix-blog";
import { makeWordPressDestination } from "./wordpress-articles";
import {
  normalizeWordPressSiteUrl,
  WordPressHttp,
  wordpressJson,
} from "./wordpress-http";
import { WorkspaceAccessService } from "./workspace-access";

type ArticleError =
  | ConflictError
  | ForbiddenError
  | NotFoundError
  | ValidationError
  | ProviderUnavailableError;
type ArticleQuotaError = ArticleError | ProductQuotaError;
type Command = typeof ArticlePublicationCommand.Type;
interface ConnectionRow {
  id: string;
  workspaceId: string;
  provider: CmsProvider;
  name: string;
  siteUrl: string;
  siteId: string | null;
  encryptedCredentials: string;
  cipherVersion: "v1";
  canPublish: boolean;
  settings: unknown;
  connectedAt: Date;
  disconnectedAt: Date | null;
}
interface ArticleRow {
  id: string;
  workspaceId: string;
  draftVersion: number;
  draftRevisionId: string;
  content: unknown;
  createdAt: Date;
  updatedAt: Date;
}
type PublicationRow = Omit<ArticlePublicationView, "scheduledAt"> & {
  scheduledAt: Date;
  createdByUserId: UserId;
  requestFingerprint: string;
};
const UserCapabilities = Schema.Struct({
  capabilities: Schema.Record(Schema.String, Schema.Boolean),
});
const wordpressScopes = ["posts", "media", "users"] as const;
const OAuthToken = Schema.Struct({
  access_token: Schema.String.check(Schema.isPattern(/^[!-~]+$/)),
  token_type: Schema.String.check(Schema.isPattern(/^bearer$/i)),
  scope: Schema.String,
  blog_id: Schema.Union([
    Schema.String.check(Schema.isPattern(/^[1-9][0-9]*$/)),
    Schema.Int.check(Schema.isGreaterThan(0)),
  ]),
  blog_url: ContentUrl,
});
const trailingSlashPattern = /\/$/;
const providerLabels: Record<CmsProvider, string> = {
  wordpress_self_hosted: "WordPress",
  wordpress_com: "WordPress",
  shopify: "Shopify",
  wix: "Wix",
  webflow: "Webflow",
};
const decodeSettings = <S extends Schema.Decoder<unknown, never>>(
  schema: S,
  value: unknown
): S["Type"] | null => {
  try {
    return Schema.decodeUnknownSync(schema)(value);
  } catch {
    return null;
  }
};
/** Human summary of the selected blog/author/collection, or null when setup is incomplete. */
const destinationSummary = (row: ConnectionRow): string | null => {
  switch (row.provider) {
    case "shopify": {
      const settings = decodeSettings(ShopifySettings, row.settings);
      return settings ? `${settings.blogTitle} · ${settings.authorName}` : null;
    }
    case "wix": {
      const settings = decodeSettings(WixSettings, row.settings);
      return settings ? `Author: ${settings.memberName}` : null;
    }
    case "webflow": {
      const settings = decodeSettings(WebflowSettings, row.settings);
      return settings ? `Collection: ${settings.collectionName}` : null;
    }
    default:
      return null;
  }
};
const parseShopifyCredential = (value: string) => {
  try {
    return Schema.decodeUnknownSync(ShopifyCredential)(JSON.parse(value));
  } catch {
    return null;
  }
};
const isReady = (row: ConnectionRow) =>
  row.provider === "wordpress_self_hosted" ||
  row.provider === "wordpress_com" ||
  destinationSummary(row) !== null;
const publicConnection = (row: ConnectionRow): CmsConnectionView => ({
  id: row.id,
  workspaceId: row.workspaceId,
  provider: row.provider,
  name: row.name,
  siteUrl: row.siteUrl,
  canPublish: row.canPublish,
  destination: destinationSummary(row),
  ready: isReady(row),
  connectedAt: row.connectedAt.toISOString(),
});
const optionsProvider = (options: ArticlePublicationOptions) =>
  "provider" in options ? options.provider : "wordpress";
const connectionFamily = (provider: CmsProvider) =>
  provider === "wordpress_self_hosted" || provider === "wordpress_com"
    ? "wordpress"
    : provider;
const publicPublication = (row: PublicationRow): ArticlePublicationView => ({
  id: row.id,
  articleId: row.articleId,
  connectionId: row.connectionId,
  revisionId: row.revisionId,
  revisionNumber: row.revisionNumber,
  operation: row.operation,
  options: row.options,
  status: row.status,
  scheduledAt: row.scheduledAt.toISOString(),
  remoteId: row.remoteId,
  remoteUrl: row.remoteUrl,
  remoteLiveId: row.remoteLiveId ?? null,
  error: row.error,
});
const invalid = (message: string, path = "article") =>
  new ValidationError({ message, issues: [{ path, message }] });
const conflict = (message: string) =>
  new ConflictError({ resource: "article", message });
const unavailable = (provider: CmsProvider = "wordpress_self_hosted") =>
  new ProviderUnavailableError({
    provider: connectionFamily(provider),
    message: `${providerLabels[provider]} connection failed. Check the site and account permissions.`,
    retryable: false,
  });
const decode = <S extends Schema.Decoder<unknown, never>>(
  schema: S,
  value: unknown
) =>
  Schema.decodeUnknownEffect(schema)(value, { onExcessProperty: "error" }).pipe(
    Effect.mapError(() => invalid("Invalid article or connection settings"))
  );
const decodeProvider = <S extends Schema.Decoder<unknown, never>>(
  schema: S,
  value: unknown
) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(() => unavailable())
  );
const notConfigured = (provider: CmsProvider) =>
  invalid(
    `${providerLabels[provider]} authorization is not configured on this installation`,
    "connection"
  );
const hash = (value: string) =>
  Effect.promise(async () => {
    const bytes = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(value)
    );
    return Array.from(new Uint8Array(bytes), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
  });
const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
};

export const ArticlePublishingConfig = Context.Reference<{
  readonly enabled: boolean;
}>("@delulu/services/ArticlePublishingConfig", {
  defaultValue: () => ({ enabled: false }),
});

/** Provider application credentials. A provider with any empty value is unavailable. */
export const CmsAppConfig = Context.Reference<{
  readonly shopify: ShopifyAppConfig;
  readonly wix: WixAppConfig;
  readonly webflow: WebflowAppConfig;
}>("@delulu/services/CmsAppConfig", {
  defaultValue: () => ({
    shopify: { clientId: "", clientSecret: "", redirectUri: "" },
    wix: { appId: "", appSecret: "", redirectUri: "", shareUrlId: "" },
    webflow: { clientId: "", clientSecret: "", redirectUri: "" },
  }),
});

export const WordPressOAuthConfig = Context.Reference<{
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
}>("@delulu/services/WordPressOAuthConfig", {
  defaultValue: () => ({ clientId: "", clientSecret: "", redirectUri: "" }),
});

const articlePageSize = 100;
const articleCursorPattern =
  /^(\d{1,16}):([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/;

export class ArticleService extends Context.Service<
  ArticleService,
  {
    readonly list: (
      auth: AuthContext,
      workspaceId: string,
      cursor?: string
    ) => Effect.Effect<
      { data: readonly ArticleView[]; nextCursor: string | null },
      ArticleQuotaError
    >;
    readonly get: (
      auth: AuthContext,
      workspaceId: string,
      id: string
    ) => Effect.Effect<ArticleView, ArticleQuotaError>;
    readonly create: (
      auth: AuthContext,
      workspaceId: string,
      input: typeof ArticleCreate.Type
    ) => Effect.Effect<ArticleView, ArticleQuotaError>;
    readonly save: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      input: typeof ArticleSave.Type
    ) => Effect.Effect<ArticleView, ArticleQuotaError>;
    readonly publish: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      input: Command
    ) => Effect.Effect<ArticlePublicationView, ArticleQuotaError>;
    readonly cancel: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      publicationId: string
    ) => Effect.Effect<ArticlePublicationView, ArticleQuotaError>;
    readonly retry: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      publicationId: string
    ) => Effect.Effect<ArticlePublicationView, ArticleQuotaError>;
    readonly reconcile: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      publicationId: string,
      remoteId: string
    ) => Effect.Effect<ArticlePublicationView, ArticleQuotaError>;
    readonly connections: (
      auth: AuthContext,
      workspaceId: string
    ) => Effect.Effect<
      {
        data: readonly CmsConnectionView[];
        wordpressComAvailable: boolean;
        selfHostedAvailable: boolean;
        providers: Record<CmsAuthorizationProvider, boolean>;
        unavailableReason: string | null;
      },
      ArticleQuotaError
    >;
    readonly connectWordPress: (
      auth: AuthContext,
      workspaceId: string,
      input: typeof WordPressConnect.Type
    ) => Effect.Effect<CmsConnectionView, ArticleQuotaError>;
    readonly disconnect: (
      auth: AuthContext,
      workspaceId: string,
      id: string
    ) => Effect.Effect<{ disconnected: boolean }, ArticleQuotaError>;
    readonly beginWordPressCom: (
      auth: AuthContext,
      workspaceId: string
    ) => Effect.Effect<{ url: string }, ArticleQuotaError>;
    readonly completeWordPressCom: (
      auth: AuthContext,
      workspaceId: string,
      input: { state: string; code: string }
    ) => Effect.Effect<CmsConnectionView, ArticleQuotaError>;
    readonly beginAuthorization: (
      auth: AuthContext,
      workspaceId: string,
      provider: CmsAuthorizationProvider,
      input: typeof CmsAuthorizationStart.Type
    ) => Effect.Effect<{ url: string }, ArticleQuotaError>;
    readonly completeAuthorization: (
      auth: AuthContext,
      workspaceId: string,
      provider: CmsAuthorizationProvider,
      input: typeof CmsAuthorizationCallback.Type
    ) => Effect.Effect<
      {
        connection: CmsConnectionView | null;
        sites: readonly { id: string; name: string }[];
      },
      ArticleQuotaError
    >;
    readonly destinationChoices: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      query: CmsChoicesQuery
    ) => Effect.Effect<CmsDestinationChoices, ArticleQuotaError>;
    readonly configureDestination: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      input: CmsDestinationInput
    ) => Effect.Effect<CmsConnectionView, ArticleQuotaError>;
    readonly executePublication: (
      workspaceId: string,
      publicationId: string
    ) => Effect.Effect<number | null>;
  }
>()("@delulu/services/ArticleService") {
  static readonly layer = Layer.effect(
    ArticleService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const publicationLease = sql`interval '2 minutes'`;
      const access = yield* WorkspaceAccessService;
      const cipher = yield* TokenCipher;
      const http = yield* WordPressHttp;
      const cmsHttp = yield* CmsHttp;
      const jobs = yield* JobService;
      const quota = yield* QuotaGuard;
      const entitlements = yield* EntitlementPolicy;
      const publishingEnabled =
        (yield* entitlements.isCommunity) ||
        (yield* ArticlePublishingConfig).enabled;
      const oauth = yield* WordPressOAuthConfig;
      const oauthAvailable = Boolean(
        oauth.clientId && oauth.clientSecret && oauth.redirectUri
      );
      const apps = yield* CmsAppConfig;
      const providerAvailable: Record<CmsAuthorizationProvider, boolean> = {
        shopify: Boolean(
          apps.shopify.clientId &&
            apps.shopify.clientSecret &&
            apps.shopify.redirectUri
        ),
        wix: Boolean(
          apps.wix.appId && apps.wix.appSecret && apps.wix.redirectUri
        ),
        webflow: Boolean(
          apps.webflow.clientId &&
            apps.webflow.clientSecret &&
            apps.webflow.redirectUri
        ),
      };
      const destinations = {
        wordpress: makeWordPressDestination(http),
        shopify: makeShopifyDestination(cmsHttp),
        wix: makeWixDestination(cmsHttp, apps.wix),
        webflow: makeWebflowDestination(cmsHttp),
      } satisfies Record<string, ArticleDestination>;
      const destinationOf = (provider: CmsProvider): ArticleDestination =>
        destinations[connectionFamily(provider)];
      const requireCmsEnabled = () =>
        publishingEnabled
          ? Effect.void
          : Effect.fail(
              new ForbiddenError({
                message:
                  "Article publishing is not available on this installation yet",
              })
            );
      const authorize = Effect.fn("ArticleService.authorize")(function* (
        auth: AuthContext,
        workspaceId: string,
        scope:
          | "posts:read"
          | "posts:write"
          | "accounts:read"
          | "accounts:write",
        direct = false
      ) {
        const actor = yield* access.require({ workspaceId, auth, scope });
        if (direct && !rolePermissions[actor.role].publishDirect) {
          return yield* new ForbiddenError({
            message:
              "An owner or administrator must select an article for remote publication",
          });
        }
        return actor;
      });
      const assetUrls = Effect.fn("ArticleService.assetUrls")(function* (
        workspaceId: string,
        content: typeof ArticleContent.Type,
        featuredMediaId?: string
      ) {
        const assets = new Map<string, string>();
        if (
          content.title.length > 1000 ||
          JSON.stringify(content).length > 1_000_000
        ) {
          return yield* invalid("Article content is too large");
        }
        const imageBlocks = content.document.blocks.filter(
          (block) => block.type === "image"
        );
        for (const block of imageBlocks) {
          if (
            block.media.thumbnailMediaId ||
            block.media.thumbnailTimestamp !== undefined
          ) {
            return yield* invalid(
              "Article images do not support video thumbnail settings",
              "content.document"
            );
          }
        }
        const ids = [
          ...new Set([
            ...imageBlocks.map((block): string => block.media.id),
            ...(featuredMediaId === undefined ? [] : [featuredMediaId]),
          ]),
        ];
        if (ids.length === 0) {
          return assets;
        }
        const rows = yield* sql<{
          id: string;
          url: string;
        }>`SELECT id, url FROM media WHERE id IN ${sql.in(ids)} AND workspace_id = ${workspaceId} AND media_type = 'image' AND status = 'ready' AND deleted_at IS NULL`.pipe(
          Effect.orDie
        );
        if (rows.length !== ids.length) {
          return yield* invalid(
            "Article images must be ready images in this workspace",
            "content.document"
          );
        }
        for (const row of rows) {
          assets.set(row.id, row.url);
        }
        return assets;
      });
      const readPublications = Effect.fn("ArticleService.readPublications")(
        function* (workspaceId: string, articleId: string) {
          yield* sql`UPDATE article_publications SET status = 'unknown', error = 'Execution stopped without a confirmed outcome. Check the site before taking further action.', updated_at = now() WHERE workspace_id = ${workspaceId} AND article_id = ${articleId} AND status = 'running' AND updated_at + ${publicationLease} <= now()`.pipe(
            Effect.orDie
          );
          const rows =
            yield* sql<PublicationRow>`SELECT p.*, r.revision_number FROM article_publications p JOIN article_revisions r ON r.id = p.revision_id WHERE p.workspace_id = ${workspaceId} AND p.article_id = ${articleId} ORDER BY p.created_at DESC, p.id`.pipe(
              Effect.orDie
            );
          return rows.map(publicPublication);
        }
      );
      const read = Effect.fn("ArticleService.read")(function* (
        workspaceId: string,
        id: string
      ) {
        const rows =
          yield* sql<ArticleRow>`SELECT a.*, r.content FROM articles a JOIN article_revisions r ON r.id = a.draft_revision_id WHERE a.id = ${id} AND a.workspace_id = ${workspaceId}`.pipe(
            Effect.orDie
          );
        const row = rows[0];
        if (!row) {
          return yield* new NotFoundError({
            resource: "article",
            message: "Article not found",
          });
        }
        return {
          id: row.id,
          workspaceId: row.workspaceId,
          draftVersion: row.draftVersion,
          draftRevisionId: row.draftRevisionId,
          content: yield* decode(ArticleContent, row.content),
          publications: yield* readPublications(workspaceId, id),
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        };
      });
      const connection = Effect.fn("ArticleService.connection")(function* (
        workspaceId: string,
        id: string
      ) {
        const rows = yield* sql<
          ConnectionRow & { grantEpoch: string }
        >`SELECT *, extract(epoch FROM connected_at)::text AS grant_epoch FROM cms_connections WHERE id = ${id} AND workspace_id = ${workspaceId} AND disconnected_at IS NULL`.pipe(
          Effect.orDie
        );
        if (!rows[0]) {
          return yield* new NotFoundError({
            resource: "cms_connection",
            message: "CMS connection not found",
          });
        }
        return rows[0];
      });
      // A token refresh preserves connected_at. Reconnecting creates a new grant.
      // Compare the original microsecond timestamp inside the statement that uses it.
      const sameGrant = (
        destination: ConnectionRow & { grantEpoch: string }
      ) => sql`EXISTS (
                SELECT 1 FROM cms_connections c
                WHERE c.id=${destination.id} AND c.id=p.connection_id AND c.workspace_id=p.workspace_id
                  AND c.disconnected_at IS NULL AND c.provider=${destination.provider}
                  AND extract(epoch FROM c.connected_at)=${destination.grantEpoch}::numeric
                  AND c.site_id IS NOT DISTINCT FROM ${destination.siteId}::text
                  AND c.site_url=${destination.siteUrl} AND c.can_publish=${destination.canPublish}
                  AND c.settings=${JSON.stringify(destination.settings)}::jsonb
              )`;
      /** Decrypts a connection credential, rotating an expiring Shopify token under a row lock. */
      const credentialFor = Effect.fn("ArticleService.credentialFor")(
        function* (row: ConnectionRow) {
          const reconnect = () =>
            invalid(
              `Reconnect the ${providerLabels[row.provider]} connection`,
              "connection"
            );
          const current = yield* cipher
            .decrypt({
              ciphertext: row.encryptedCredentials,
              cipherVersion: row.cipherVersion,
            })
            .pipe(Effect.mapError(reconnect));
          if (row.provider !== "shopify") {
            return current;
          }
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          const parsed = parseShopifyCredential(current);
          if (!parsed) {
            return yield* reconnect();
          }
          if (!shopifyNeedsRefresh(parsed, now)) {
            return current;
          }
          // Shopify rotates the refresh token on every refresh, so only one
          // refresh per connection may run at a time.
          return yield* sql
            .withTransaction(
              Effect.gen(function* () {
                const rows = yield* sql<{
                  encryptedCredentials: string;
                  cipherVersion: "v1";
                }>`SELECT encrypted_credentials, cipher_version FROM cms_connections WHERE id = ${row.id} AND disconnected_at IS NULL FOR UPDATE`.pipe(
                  Effect.orDie
                );
                if (!rows[0]) {
                  return yield* reconnect();
                }
                const latest = yield* cipher
                  .decrypt({
                    ciphertext: rows[0].encryptedCredentials,
                    cipherVersion: rows[0].cipherVersion,
                  })
                  .pipe(Effect.mapError(reconnect));
                const latestParsed = parseShopifyCredential(latest);
                if (!latestParsed) {
                  return yield* reconnect();
                }
                if (!shopifyNeedsRefresh(latestParsed, now)) {
                  return latest;
                }
                const rotated = yield* refreshShopifyToken(
                  cmsHttp,
                  apps.shopify,
                  row.siteId ?? "",
                  latestParsed,
                  now
                ).pipe(Effect.mapError(reconnect));
                const serialized = JSON.stringify(rotated);
                const encrypted = yield* cipher
                  .encrypt(serialized)
                  .pipe(Effect.orDie);
                yield* sql`UPDATE cms_connections SET encrypted_credentials = ${encrypted.ciphertext}, cipher_version = ${encrypted.cipherVersion} WHERE id = ${row.id}`.pipe(
                  Effect.orDie
                );
                return serialized;
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
        }
      );
      const destinationConnection = Effect.fn(
        "ArticleService.destinationConnection"
      )(function* (row: ConnectionRow) {
        return {
          provider: row.provider,
          siteUrl: row.siteUrl,
          siteId: row.siteId,
          settings: row.settings,
          credential: yield* credentialFor(row),
        } satisfies DestinationConnection;
      });
      /** Resolves workspace assets and renders the selected revision for a provider. */
      const prepareContent = Effect.fn("ArticleService.prepareContent")(
        function* (
          workspaceId: string,
          content: typeof ArticleContent.Type,
          options: ArticlePublicationOptions
        ) {
          const featured =
            "featuredImage" in options ? options.featuredImage : undefined;
          const assets = yield* assetUrls(
            workspaceId,
            content,
            featured?.mediaId
          );
          const resolveAsset = (mediaId: string) => assets.get(mediaId);
          return {
            title: content.title,
            summary: content.summary,
            document: content.document,
            html: renderArticleHtml(content.document, resolveAsset),
            resolveAsset,
            featuredImage: featured
              ? {
                  url: assets.get(featured.mediaId)!,
                  altText: featured.altText,
                }
              : null,
          } satisfies DestinationContent;
        }
      );
      /** Upserts a verified connection. A reconnect keeps the row, its selection settings and its publications. */
      const persistConnection = Effect.fn("ArticleService.persistConnection")(
        function* (
          auth: AuthContext,
          workspaceId: string,
          input: {
            provider: CmsProvider;
            name: string;
            siteUrl: string;
            siteId: string | null;
            credential: string;
            canPublish: boolean;
          }
        ) {
          const encrypted = yield* cipher
            .encrypt(input.credential)
            .pipe(Effect.orDie);
          return yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* quota.lock(workspaceId);
                yield* authorize(auth, workspaceId, "accounts:write");
                yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${stableJson(["cms", workspaceId, input.siteId ?? input.siteUrl, input.provider])}, 0))`.pipe(
                  Effect.orDie
                );
                const previous = yield* sql<{
                  id: string;
                  disconnectedAt: Date | null;
                }>`SELECT id, disconnected_at FROM cms_connections WHERE workspace_id = ${workspaceId} AND provider = ${input.provider} AND COALESCE(site_id, site_url) = ${input.siteId ?? input.siteUrl} FOR UPDATE`.pipe(
                  Effect.orDie
                );
                const connectionId = previous[0]?.id ?? crypto.randomUUID();
                if (!previous[0] || previous[0].disconnectedAt !== null) {
                  yield* quota.charge({
                    workspaceId,
                    resource: "socialAccounts",
                    idempotencyKey: previous[0]
                      ? `cms-activation:${connectionId}:${crypto.randomUUID()}`
                      : `cms:${connectionId}`,
                  });
                }
                const rows = previous[0]
                  ? yield* sql<ConnectionRow>`UPDATE cms_connections SET name = ${input.name}, site_url = ${input.siteUrl}, encrypted_credentials = ${encrypted.ciphertext}, cipher_version = ${encrypted.cipherVersion}, can_publish = ${input.canPublish}, connected_at = now(), disconnected_at = NULL WHERE id = ${previous[0].id} RETURNING *`.pipe(
                      Effect.orDie
                    )
                  : yield* sql<ConnectionRow>`INSERT INTO cms_connections (id, workspace_id, provider, name, site_url, site_id, encrypted_credentials, cipher_version, can_publish) VALUES (${connectionId}, ${workspaceId}, ${input.provider}, ${input.name}, ${input.siteUrl}, ${input.siteId}, ${encrypted.ciphertext}, ${encrypted.cipherVersion}, ${input.canPublish}) RETURNING *`.pipe(
                      Effect.orDie
                    );
                yield* quota.refreshConnections(workspaceId);
                return publicConnection(rows[0]!);
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
        }
      );
      const storeConnection = Effect.fn("ArticleService.storeConnection")(
        function* (
          auth: AuthContext,
          workspaceId: string,
          input: {
            provider: "wordpress_self_hosted" | "wordpress_com";
            name: string;
            siteUrl: string;
            siteId: string | null;
            authorization: string;
          }
        ) {
          const capabilities = yield* http
            .request({ ...input, path: "users/me?context=edit", method: "GET" })
            .pipe(
              Effect.mapError(() => unavailable()),
              Effect.flatMap((value) => decodeProvider(UserCapabilities, value))
            );
          if (!capabilities.capabilities.edit_posts) {
            return yield* invalid(
              "The WordPress account needs permission to edit posts",
              "connection"
            );
          }
          return yield* persistConnection(auth, workspaceId, {
            provider: input.provider,
            name: input.name,
            siteUrl: input.siteUrl,
            siteId: input.siteId,
            credential: input.authorization,
            canPublish: Boolean(capabilities.capabilities.publish_posts),
          });
        }
      );
      const get = Effect.fn("ArticleService.get")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string
      ) {
        yield* authorize(auth, workspaceId, "posts:read");
        return yield* read(workspaceId, id);
      });
      const list = Effect.fn("ArticleService.list")(function* (
        auth: AuthContext,
        workspaceId: string,
        cursor?: string
      ) {
        yield* authorize(auth, workspaceId, "posts:read");
        const prefix = `articles:${workspaceId}:`;
        const position = cursor?.startsWith(prefix)
          ? articleCursorPattern.exec(cursor.slice(prefix.length))
          : null;
        if (
          cursor !== undefined &&
          !(position && Number.isSafeInteger(Number(position[1])))
        ) {
          return yield* invalid("Invalid article cursor", "cursor");
        }
        // Keep PostgreSQL microseconds even when two edits share a JS millisecond.
        const boundary = position
          ? sql`'epoch'::timestamptz + ${position[1]}::double precision * interval '1 microsecond'`
          : sql``;
        const before = position
          ? sql`AND (a.updated_at < ${boundary} OR (a.updated_at = ${boundary} AND a.id > ${position[2]}))`
          : sql``;
        const page = yield* sql<ArticleRow & { micros: string }>`
          SELECT a.*, r.content, (extract(epoch FROM a.updated_at)*1000000)::bigint::text AS micros
          FROM articles a JOIN article_revisions r ON r.id = a.draft_revision_id
          WHERE a.workspace_id = ${workspaceId} ${before}
          ORDER BY a.updated_at DESC, a.id LIMIT ${articlePageSize + 1}`.pipe(
          Effect.orDie
        );
        const rows = page.slice(0, articlePageSize);
        const last = rows.at(-1);
        if (!last) {
          return { data: [], nextCursor: null };
        }
        const ids = rows.map((row) => row.id);
        yield* sql`UPDATE article_publications SET status = 'unknown', error = 'Execution stopped without a confirmed outcome. Check the site before taking further action.', updated_at = now() WHERE workspace_id = ${workspaceId} AND article_id IN ${sql.in(ids)} AND status = 'running' AND updated_at + ${publicationLease} <= now()`.pipe(
          Effect.orDie
        );
        const publications =
          yield* sql<PublicationRow>`SELECT p.*, r.revision_number FROM article_publications p JOIN article_revisions r ON r.id = p.revision_id WHERE p.workspace_id = ${workspaceId} AND p.article_id IN ${sql.in(ids)} ORDER BY p.created_at DESC, p.id`.pipe(
            Effect.orDie
          );
        const grouped = new Map<string, ArticlePublicationView[]>();
        for (const publication of publications) {
          const items = grouped.get(publication.articleId) ?? [];
          items.push(publicPublication(publication));
          grouped.set(publication.articleId, items);
        }
        return {
          nextCursor:
            page.length > articlePageSize
              ? prefix + last.micros + ":" + last.id
              : null,
          data: yield* Effect.forEach(rows, (row) =>
            Effect.gen(function* () {
              return {
                id: row.id,
                workspaceId: row.workspaceId,
                draftVersion: row.draftVersion,
                draftRevisionId: row.draftRevisionId,
                content: yield* decode(ArticleContent, row.content),
                publications: grouped.get(row.id) ?? [],
                createdAt: row.createdAt.toISOString(),
                updatedAt: row.updatedAt.toISOString(),
              };
            })
          ),
        };
      });
      const create = Effect.fn("ArticleService.create")(function* (
        auth: AuthContext,
        workspaceId: string,
        input: typeof ArticleCreate.Type
      ) {
        yield* authorize(auth, workspaceId, "posts:write");
        yield* requireCmsEnabled();
        const value = yield* decode(ArticleCreate, input);
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.requireActive(workspaceId);
              yield* assetUrls(workspaceId, value.content);
              yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${stableJson(["article", workspaceId, value.idempotencyKey])}, 0))`.pipe(
                Effect.orDie
              );
              const existing = yield* sql<{
                id: string;
                content: unknown;
              }>`SELECT a.id, r.content FROM articles a JOIN article_revisions r ON r.article_id = a.id AND r.revision_number = 1 WHERE a.workspace_id = ${workspaceId} AND a.creation_key = ${value.idempotencyKey}`.pipe(
                Effect.orDie
              );
              if (existing[0]) {
                if (
                  stableJson(existing[0].content) !== stableJson(value.content)
                ) {
                  return yield* conflict(
                    "This creation request was already used with different content"
                  );
                }
                return yield* read(workspaceId, existing[0].id);
              }
              const id = crypto.randomUUID();
              const revisionId = crypto.randomUUID();
              yield* quota.charge({
                workspaceId,
                resource: "monthlyPosts",
                idempotencyKey: `article:${id}`,
              });
              yield* sql`INSERT INTO articles (id, workspace_id, draft_revision_id, draft_version, creation_key, created_by_user_id) VALUES (${id}, ${workspaceId}, ${revisionId}, 1, ${value.idempotencyKey}, ${auth.userId})`.pipe(
                Effect.orDie
              );
              yield* sql`INSERT INTO article_revisions (id, article_id, revision_number, content, created_by_user_id) VALUES (${revisionId}, ${id}, 1, ${JSON.stringify(value.content)}::jsonb, ${auth.userId})`.pipe(
                Effect.orDie
              );
              return yield* read(workspaceId, id);
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      const save = Effect.fn("ArticleService.save")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string,
        input: typeof ArticleSave.Type
      ) {
        yield* authorize(auth, workspaceId, "posts:write");
        const value = yield* decode(ArticleSave, input);
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.requireActive(workspaceId);
              yield* assetUrls(workspaceId, value.content);
              const rows = yield* sql<{
                draftVersion: number;
              }>`SELECT draft_version FROM articles WHERE id = ${id} AND workspace_id = ${workspaceId} FOR UPDATE`.pipe(
                Effect.orDie
              );
              if (!rows[0]) {
                return yield* new NotFoundError({
                  resource: "article",
                  message: "Article not found",
                });
              }
              if (rows[0].draftVersion !== value.expectedVersion) {
                return yield* conflict(
                  "This article changed. Reload the latest draft before saving."
                );
              }
              const revisionId = crypto.randomUUID();
              yield* sql`INSERT INTO article_revisions (id, article_id, revision_number, content, created_by_user_id) VALUES (${revisionId}, ${id}, ${value.expectedVersion + 1}, ${JSON.stringify(value.content)}::jsonb, ${auth.userId})`.pipe(
                Effect.orDie
              );
              yield* sql`UPDATE articles SET draft_revision_id = ${revisionId}, draft_version = draft_version + 1, updated_at = now() WHERE id = ${id}`.pipe(
                Effect.orDie
              );
              return yield* read(workspaceId, id);
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      const publish = Effect.fn("ArticleService.publish")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string,
        input: Command
      ) {
        yield* authorize(auth, workspaceId, "posts:write", true);
        yield* requireCmsEnabled();
        const value = yield* decode(ArticlePublicationCommand, input);
        const fingerprint = yield* hash(
          stableJson({ articleId: id, ...value })
        );
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.requireActive(workspaceId);
              yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${stableJson(["article-publication", workspaceId, value.idempotencyKey])}, 0))`.pipe(
                Effect.orDie
              );
              const existing =
                yield* sql<PublicationRow>`SELECT p.*, r.revision_number FROM article_publications p JOIN article_revisions r ON r.id = p.revision_id WHERE p.workspace_id = ${workspaceId} AND p.idempotency_key = ${value.idempotencyKey}`.pipe(
                  Effect.orDie
                );
              if (existing[0]) {
                if (existing[0].requestFingerprint !== fingerprint) {
                  return yield* conflict(
                    "This publication request was already used with different settings"
                  );
                }
                return publicPublication(existing[0]);
              }
              // Only new schedules must still be in the future. A lost receipt can be replayed later.
              const now = yield* DateTime.now;
              const scheduledAt =
                value.scheduledAt === undefined
                  ? DateTime.toDateUtc(now)
                  : new Date(value.scheduledAt);
              if (
                !Number.isFinite(scheduledAt.getTime()) ||
                (value.scheduledAt !== undefined &&
                  scheduledAt.getTime() <= DateTime.toEpochMillis(now))
              ) {
                return yield* invalid(
                  "Choose a future publication time",
                  "scheduledAt"
                );
              }
              const articles = yield* sql<{
                draftRevisionId: string;
                draftVersion: number;
              }>`SELECT draft_revision_id, draft_version FROM articles WHERE id = ${id} AND workspace_id = ${workspaceId} FOR UPDATE`.pipe(
                Effect.orDie
              );
              if (!articles[0]) {
                return yield* new NotFoundError({
                  resource: "article",
                  message: "Article not found",
                });
              }
              const article = articles[0];
              if (article.draftVersion !== value.expectedVersion) {
                return yield* conflict(
                  "Select the latest saved draft before publishing"
                );
              }
              const destination = yield* connection(
                workspaceId,
                value.connectionId
              );
              if (
                optionsProvider(value.options) !==
                connectionFamily(destination.provider)
              ) {
                return yield* invalid(
                  `Choose ${providerLabels[destination.provider]} publication options for this destination`,
                  "options"
                );
              }
              if (!isReady(destination)) {
                return yield* invalid(
                  `Finish setting up this ${providerLabels[destination.provider]} destination before publishing`,
                  "connectionId"
                );
              }
              if (value.options.status !== "draft" && !destination.canPublish) {
                return yield* invalid(
                  `This ${providerLabels[destination.provider]} account can save remote drafts but cannot publish`,
                  "options.status"
                );
              }
              const selected = yield* sql<{
                content: unknown;
              }>`SELECT content FROM article_revisions WHERE id = ${article.draftRevisionId}`.pipe(
                Effect.orDie
              );
              const selectedContent = yield* decode(
                ArticleContent,
                selected[0]?.content
              );
              const ineligible = destinationOf(destination.provider).validate(
                selectedContent,
                value.options
              );
              if (ineligible) {
                return yield* invalid(ineligible, "content");
              }
              if (
                "featuredImage" in value.options &&
                value.options.featuredImage
              ) {
                yield* assetUrls(
                  workspaceId,
                  selectedContent,
                  value.options.featuredImage.mediaId
                );
              }
              const previous =
                yield* sql<PublicationRow>`SELECT p.*, r.revision_number FROM article_publications p JOIN article_revisions r ON r.id = p.revision_id WHERE p.article_id = ${id} AND p.connection_id = ${value.connectionId} ORDER BY p.created_at DESC, p.id`.pipe(
                  Effect.orDie
                );
              if (
                previous.some((publication) =>
                  ["queued", "running", "unknown"].includes(publication.status)
                )
              ) {
                return yield* conflict(
                  "Resolve or cancel the existing publication before selecting another revision"
                );
              }
              const created = previous.find(
                (publication) =>
                  publication.operation === "create" &&
                  publication.status === "succeeded"
              );
              if (value.operation === "create" && created) {
                return yield* conflict(
                  "This article already has a creation operation for this site. Use an explicit update after a confirmed publication."
                );
              }
              if (
                value.operation === "update" &&
                (!created ||
                  created.status !== "succeeded" ||
                  !created.remoteId)
              ) {
                return yield* conflict(
                  "An update requires a confirmed remote post. It never creates a replacement post."
                );
              }
              const publicationId = crypto.randomUUID();
              yield* sql`INSERT INTO article_publications (id, workspace_id, article_id, connection_id, revision_id, operation, options, idempotency_key, request_fingerprint, scheduled_at, remote_id, remote_live_id, created_by_user_id) VALUES (${publicationId}, ${workspaceId}, ${id}, ${value.connectionId}, ${article.draftRevisionId}, ${value.operation}, ${JSON.stringify(value.options)}::jsonb, ${value.idempotencyKey}, ${fingerprint}, ${scheduledAt}, ${value.operation === "update" ? created!.remoteId : null}, ${value.operation === "update" ? (created!.remoteLiveId ?? null) : null}, ${auth.userId})`.pipe(
                Effect.orDie
              );
              yield* jobs.enqueue({
                workspaceId,
                payload: { _tag: "PublishArticle", publicationId },
                runAt: scheduledAt,
                idempotencyKey: `article-publication:${publicationId}`,
                maxAttempts: 1,
              });
              const publications = yield* readPublications(workspaceId, id);
              return publications.find((item) => item.id === publicationId)!;
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      const cancel = Effect.fn("ArticleService.cancel")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string,
        publicationId: string
      ) {
        yield* authorize(auth, workspaceId, "posts:write", true);
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.requireActive(workspaceId);
              yield* sql`SELECT id FROM articles WHERE id = ${id} AND workspace_id = ${workspaceId} FOR UPDATE`.pipe(
                Effect.orDie
              );
              const rows = yield* sql<{
                status: string;
              }>`SELECT status FROM article_publications WHERE id = ${publicationId} AND article_id = ${id} AND workspace_id = ${workspaceId} FOR UPDATE`.pipe(
                Effect.orDie
              );
              if (!rows[0]) {
                return yield* new NotFoundError({
                  resource: "article_publication",
                  message: "Publication not found",
                });
              }
              if (
                rows[0].status !== "queued" &&
                rows[0].status !== "cancelled"
              ) {
                return yield* conflict(
                  "Only a publication that has not started can be cancelled"
                );
              }
              yield* sql`UPDATE article_publications SET status = 'cancelled', updated_at = now() WHERE id = ${publicationId}`.pipe(
                Effect.orDie
              );
              yield* jobs.cancel(`article-publication:${publicationId}`);
              return (yield* readPublications(workspaceId, id)).find(
                (item) => item.id === publicationId
              )!;
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      const retry = Effect.fn("ArticleService.retry")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string,
        publicationId: string
      ) {
        yield* authorize(auth, workspaceId, "posts:write", true);
        yield* requireCmsEnabled();
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.requireActive(workspaceId);
              yield* sql`SELECT id FROM articles WHERE id = ${id} AND workspace_id = ${workspaceId} FOR UPDATE`.pipe(
                Effect.orDie
              );
              const rows = yield* sql<{
                status: string;
              }>`SELECT status FROM article_publications WHERE id = ${publicationId} AND article_id = ${id} AND workspace_id = ${workspaceId} FOR UPDATE`.pipe(
                Effect.orDie
              );
              if (!rows[0]) {
                return yield* new NotFoundError({
                  resource: "article_publication",
                  message: "Publication not found",
                });
              }
              if (rows[0].status === "queued") {
                return (yield* readPublications(workspaceId, id)).find(
                  (item) => item.id === publicationId
                )!;
              }
              if (rows[0].status !== "failed") {
                return yield* conflict(
                  "Only a confirmed failure can be retried. Verify an unknown outcome against the site first."
                );
              }
              const active = yield* sql<{
                id: string;
              }>`SELECT other.id FROM article_publications other JOIN article_publications current ON current.id = ${publicationId} WHERE other.article_id = ${id} AND other.connection_id = current.connection_id AND other.id <> current.id AND (other.status IN ('queued','running','unknown') OR (current.operation = 'create' AND other.operation = 'create' AND other.status = 'succeeded'))`.pipe(
                Effect.orDie
              );
              if (active[0]) {
                return yield* conflict("Another publication is unresolved");
              }
              yield* sql`UPDATE article_publications SET status = 'queued', error = NULL, updated_at = now() WHERE id = ${publicationId}`.pipe(
                Effect.orDie
              );
              yield* jobs.enqueue({
                workspaceId,
                payload: { _tag: "PublishArticle", publicationId },
                runAt: DateTime.toDateUtc(yield* DateTime.now),
                idempotencyKey: `article-publication:${publicationId}`,
                maxAttempts: 1,
              });
              return (yield* readPublications(workspaceId, id)).find(
                (item) => item.id === publicationId
              )!;
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      const reconcile = Effect.fn("ArticleService.reconcile")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string,
        publicationId: string,
        enteredRemoteId: string
      ) {
        yield* authorize(auth, workspaceId, "posts:write", true);
        const rows =
          yield* sql<PublicationRow>`SELECT p.*, r.revision_number FROM article_publications p JOIN article_revisions r ON r.id = p.revision_id WHERE p.id = ${publicationId} AND p.article_id = ${id} AND p.workspace_id = ${workspaceId}`.pipe(
            Effect.orDie
          );
        const publication = rows[0];
        if (!publication) {
          return yield* new NotFoundError({
            resource: "article_publication",
            message: "Publication not found",
          });
        }
        const destination = yield* connection(
          workspaceId,
          publication.connectionId
        );
        const provider = destinationOf(destination.provider);
        const remoteId = provider.normalizeRemoteId(enteredRemoteId);
        if (remoteId === null) {
          return yield* invalid(
            `Enter the ${provider.remoteIdHint}`,
            "remoteId"
          );
        }
        if (
          publication.status !== "unknown" ||
          (publication.remoteId !== null && publication.remoteId !== remoteId)
        ) {
          return yield* conflict(
            "This publication cannot be reconciled with that remote post"
          );
        }
        const revisions = yield* sql<{
          content: unknown;
        }>`SELECT content FROM article_revisions WHERE id = ${publication.revisionId}`.pipe(
          Effect.orDie
        );
        const content = yield* prepareContent(
          workspaceId,
          yield* decode(ArticleContent, revisions[0]?.content),
          publication.options
        );
        const remote = yield* provider
          .verify({
            operation: publication.operation,
            connection: yield* destinationConnection(destination),
            remoteId,
            options: publication.options,
            content,
          })
          .pipe(Effect.mapError(() => unavailable(destination.provider)));
        if (!remote.matches) {
          return yield* conflict(
            "The remote post does not match this selected revision and publication status"
          );
        }
        yield* authorize(auth, workspaceId, "posts:write", true);
        // Provider reads can overlap. Only the review that still owns the
        // unknown outcome may confirm its chosen remote identity.
        const [confirmed] = yield* sql<PublicationRow>`
          UPDATE article_publications AS p
          SET status = 'succeeded', remote_id = ${remoteId},
              remote_url = ${remote.remoteUrl},
              remote_live_id = COALESCE(p.remote_live_id, ${remote.remoteLiveId}),
              error = NULL, updated_at = now()
          FROM article_revisions AS r
          WHERE p.id = ${publicationId} AND p.workspace_id = ${workspaceId}
            AND p.article_id = ${id} AND p.status = 'unknown'
            AND p.revision_id = ${publication.revisionId} AND r.id = p.revision_id
            AND p.remote_id IS NOT DISTINCT FROM ${publication.remoteId}
            AND ${sameGrant(destination)}
          RETURNING p.*, r.revision_number`.pipe(Effect.orDie);
        if (!confirmed) {
          return yield* conflict(
            "This publication or its connection changed during verification. Refresh its history before trying again."
          );
        }
        return publicPublication(confirmed);
      });
      const connections = Effect.fn("ArticleService.connections")(function* (
        auth: AuthContext,
        workspaceId: string
      ) {
        yield* authorize(auth, workspaceId, "accounts:read");
        const rows =
          yield* sql<ConnectionRow>`SELECT * FROM cms_connections WHERE workspace_id = ${workspaceId} AND disconnected_at IS NULL ORDER BY connected_at, id`.pipe(
            Effect.orDie
          );
        return {
          data: rows.map(publicConnection),
          wordpressComAvailable: oauthAvailable && publishingEnabled,
          selfHostedAvailable: http.selfHostedAvailable && publishingEnabled,
          providers: {
            shopify: providerAvailable.shopify && publishingEnabled,
            wix: providerAvailable.wix && publishingEnabled,
            webflow: providerAvailable.webflow && publishingEnabled,
          },
          unavailableReason: publishingEnabled
            ? null
            : "Article publishing is not available on this installation yet",
        };
      });
      const connectWordPress = Effect.fn("ArticleService.connectWordPress")(
        function* (
          auth: AuthContext,
          workspaceId: string,
          input: typeof WordPressConnect.Type
        ) {
          yield* authorize(auth, workspaceId, "accounts:write");
          yield* requireCmsEnabled();
          const value = yield* decode(WordPressConnect, input);
          if (!http.selfHostedAvailable) {
            return yield* invalid(
              "Self-hosted WordPress requires a runtime with guarded outbound HTTPS",
              "connection"
            );
          }
          const siteUrl = yield* Effect.try({
            try: () => normalizeWordPressSiteUrl(value.siteUrl),
            catch: () =>
              invalid(
                "Use a public HTTPS site URL without /wp-json, credentials, a custom port or query",
                "siteUrl"
              ),
          });
          const credential = new TextEncoder().encode(
            `${value.username}:${value.applicationPassword.replaceAll(" ", "")}`
          );
          const authorization = `Basic ${btoa(Array.from(credential, (byte) => String.fromCharCode(byte)).join(""))}`;
          return yield* storeConnection(auth, workspaceId, {
            provider: "wordpress_self_hosted",
            name: value.name.trim(),
            siteUrl,
            siteId: null,
            authorization,
          });
        }
      );
      const disconnect = Effect.fn("ArticleService.disconnect")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string
      ) {
        yield* authorize(auth, workspaceId, "accounts:write");
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.lock(workspaceId);
              const rows = yield* sql<{
                id: string;
              }>`UPDATE cms_connections SET disconnected_at = now(), encrypted_credentials = '' WHERE id = ${id} AND workspace_id = ${workspaceId} AND disconnected_at IS NULL RETURNING id`.pipe(
                Effect.orDie
              );
              yield* quota.refreshConnections(workspaceId);
              return { disconnected: rows.length > 0 };
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      const expiredState = () =>
        invalid(
          "This connection request expired or was already used. Start a new connection.",
          "state"
        );
      const consumeAuthorization = Effect.fnUntraced(function* (
        stateHash: string,
        workspaceId: string,
        userId: UserId,
        provider: CmsAuthorizationProvider | "wordpress_com"
      ) {
        const states = yield* sql<{
          shopDomain: string | null;
        }>`UPDATE cms_oauth_states SET consumed_at = now()
          WHERE state_hash = ${stateHash} AND workspace_id = ${workspaceId} AND user_id = ${userId}
            AND provider = ${provider} AND expires_at > now() AND consumed_at IS NULL
          RETURNING shop_domain`.pipe(Effect.orDie);
        if (!states[0]) {
          return yield* expiredState();
        }
        return states[0];
      });
      const beginWordPressCom = Effect.fn("ArticleService.beginWordPressCom")(
        function* (auth: AuthContext, workspaceId: string) {
          yield* authorize(auth, workspaceId, "accounts:write");
          yield* requireCmsEnabled();
          if (!oauthAvailable) {
            return yield* invalid(
              "WordPress.com authorization is not configured on this installation",
              "connection"
            );
          }
          const state = `${crypto.randomUUID()}${crypto.randomUUID()}`;
          const stateHash = yield* hash(state);
          yield* sql`INSERT INTO cms_oauth_states (state_hash, workspace_id, user_id, expires_at, provider) VALUES (${stateHash}, ${workspaceId}, ${auth.userId}, now() + interval '10 minutes', 'wordpress_com')`.pipe(
            Effect.orDie
          );
          const url = new URL(
            "https://public-api.wordpress.com/oauth2/authorize"
          );
          for (const [key, value] of Object.entries({
            client_id: oauth.clientId,
            redirect_uri: oauth.redirectUri,
            response_type: "code",
            scope: wordpressScopes.join(" "),
            state,
          })) {
            url.searchParams.set(key, value);
          }
          return { url: url.href };
        }
      );
      const completeWordPressCom = Effect.fn(
        "ArticleService.completeWordPressCom"
      )(function* (
        auth: AuthContext,
        workspaceId: string,
        input: { state: string; code: string }
      ) {
        yield* authorize(auth, workspaceId, "accounts:write");
        yield* requireCmsEnabled();
        if (!oauthAvailable) {
          return yield* invalid(
            "WordPress.com authorization is not configured on this installation",
            "connection"
          );
        }
        const stateHash = yield* hash(input.state);
        yield* consumeAuthorization(
          stateHash,
          workspaceId,
          auth.userId,
          "wordpress_com"
        );
        const token = yield* wordpressJson(
          "https://public-api.wordpress.com/oauth2/token",
          {
            method: "POST",
            body: new URLSearchParams({
              client_id: oauth.clientId,
              client_secret: oauth.clientSecret,
              redirect_uri: oauth.redirectUri,
              code: input.code,
              grant_type: "authorization_code",
            }),
          }
        ).pipe(
          Effect.mapError(() => unavailable()),
          Effect.flatMap((value) => decodeProvider(OAuthToken, value))
        );
        const granted = new Set(token.scope.split(" "));
        if (!wordpressScopes.every((scope) => granted.has(scope))) {
          return yield* invalid(
            "Reconnect WordPress.com and grant access to posts, media and users.",
            "connection"
          );
        }
        return yield* storeConnection(auth, workspaceId, {
          provider: "wordpress_com",
          name: new URL(token.blog_url).hostname,
          siteUrl: token.blog_url.replace(trailingSlashPattern, ""),
          siteId: String(token.blog_id),
          authorization: `Bearer ${token.access_token}`,
        });
      });
      const requireProvider = (provider: CmsAuthorizationProvider) =>
        providerAvailable[provider]
          ? Effect.void
          : Effect.fail(notConfigured(provider));
      const beginAuthorization = Effect.fn("ArticleService.beginAuthorization")(
        function* (
          auth: AuthContext,
          workspaceId: string,
          provider: CmsAuthorizationProvider,
          input: typeof CmsAuthorizationStart.Type
        ) {
          yield* authorize(auth, workspaceId, "accounts:write");
          yield* requireCmsEnabled();
          yield* requireProvider(provider);
          const value = yield* decode(CmsAuthorizationStart, input);
          const shop =
            provider === "shopify"
              ? normalizeShopDomain(value.shop ?? "")
              : null;
          if (provider === "shopify" && !shop) {
            return yield* invalid(
              "Enter the store's myshopify.com address",
              "shop"
            );
          }
          const state = `${crypto.randomUUID()}${crypto.randomUUID()}`;
          const stateHash = yield* hash(state);
          yield* sql`INSERT INTO cms_oauth_states (state_hash, workspace_id, user_id, expires_at, provider, shop_domain) VALUES (${stateHash}, ${workspaceId}, ${auth.userId}, now() + interval '10 minutes', ${provider}, ${shop})`.pipe(
            Effect.orDie
          );
          switch (provider) {
            case "shopify":
              return { url: shopifyAuthorizeUrl(apps.shopify, shop!, state) };
            case "wix":
              return { url: wixInstallUrl(apps.wix, state) };
            default:
              return { url: webflowAuthorizeUrl(apps.webflow, state) };
          }
        }
      );
      const completeAuthorization = Effect.fn(
        "ArticleService.completeAuthorization"
      )(function* (
        auth: AuthContext,
        workspaceId: string,
        provider: CmsAuthorizationProvider,
        input: typeof CmsAuthorizationCallback.Type
      ) {
        yield* authorize(auth, workspaceId, "accounts:write");
        yield* requireCmsEnabled();
        yield* requireProvider(provider);
        const value = yield* decode(CmsAuthorizationCallback, input);
        const params = new URLSearchParams(value.query);
        const state = params.get("state");
        if (!state) {
          return yield* expiredState();
        }
        const stateHash = yield* hash(state);
        const failed = () => unavailable(provider);
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        if (value.siteId !== undefined) {
          if (provider !== "webflow") {
            return yield* invalid("Unexpected site selection", "siteId");
          }
          const grants = yield* sql<{
            encryptedGrant: string;
          }>`UPDATE cms_oauth_states s SET encrypted_grant = NULL FROM (SELECT state_hash, encrypted_grant FROM cms_oauth_states WHERE state_hash = ${stateHash} AND workspace_id = ${workspaceId} AND user_id = ${auth.userId} AND provider = 'webflow' AND expires_at > now() AND encrypted_grant IS NOT NULL FOR UPDATE) pending WHERE s.state_hash = pending.state_hash RETURNING pending.encrypted_grant`.pipe(
            Effect.orDie
          );
          if (!grants[0]) {
            return yield* expiredState();
          }
          const token = yield* cipher
            .decrypt({
              ciphertext: grants[0].encryptedGrant,
              cipherVersion: "v1",
            })
            .pipe(Effect.mapError(expiredState));
          const sites = yield* webflowSites(cmsHttp, token).pipe(
            Effect.mapError(failed)
          );
          const site = sites.find((candidate) => candidate.id === value.siteId);
          if (!site) {
            return yield* invalid(
              "Choose a site included in the Webflow authorization",
              "siteId"
            );
          }
          return {
            connection: yield* persistConnection(auth, workspaceId, {
              provider: "webflow",
              name: site.name,
              siteUrl: site.siteUrl,
              siteId: site.id,
              credential: token,
              canPublish: true,
            }),
            sites: [],
          };
        }
        const callback = yield* consumeAuthorization(
          stateHash,
          workspaceId,
          auth.userId,
          provider
        );
        switch (provider) {
          case "shopify": {
            const shop = normalizeShopDomain(params.get("shop") ?? "");
            const code = params.get("code");
            const verified = yield* Effect.promise(() =>
              verifyShopifyCallback(apps.shopify.clientSecret, params)
            );
            if (!(shop && code && verified && shop === callback.shopDomain)) {
              return yield* invalid(
                "The Shopify authorization could not be verified. Start a new connection.",
                "state"
              );
            }
            const grant = yield* exchangeShopifyCode(
              cmsHttp,
              apps.shopify,
              shop,
              code,
              now
            ).pipe(Effect.mapError(failed));
            const store = yield* shopifyShop(
              cmsHttp,
              shop,
              grant.credential.accessToken
            ).pipe(Effect.mapError(failed));
            return {
              connection: yield* persistConnection(auth, workspaceId, {
                provider: "shopify",
                name: store.name,
                siteUrl: store.siteUrl,
                siteId: shop,
                credential: JSON.stringify(grant.credential),
                canPublish: grant.canPublish,
              }),
              sites: [],
            };
          }
          case "wix": {
            const instanceId = params.get("instanceId");
            const signedInstance = params.get("signedInstance");
            const verified =
              instanceId !== null &&
              signedInstance !== null &&
              (yield* Effect.promise(() =>
                verifyWixSignedInstance(
                  apps.wix.appSecret,
                  signedInstance,
                  instanceId
                )
              ));
            if (!(verified && instanceId)) {
              return yield* invalid(
                "The Wix installation could not be verified. Install the app again.",
                "state"
              );
            }
            const token = yield* wixAccessToken(
              cmsHttp,
              apps.wix,
              instanceId
            ).pipe(Effect.mapError(failed));
            const site = yield* wixInstance(cmsHttp, token).pipe(
              Effect.mapError(failed)
            );
            if (site.instanceId !== instanceId) {
              return yield* failed();
            }
            return {
              connection: yield* persistConnection(auth, workspaceId, {
                provider: "wix",
                name: site.name,
                siteUrl: site.siteUrl,
                siteId: site.siteId,
                credential: instanceId,
                canPublish: true,
              }),
              sites: [],
            };
          }
          default: {
            const code = params.get("code");
            if (!code) {
              return yield* expiredState();
            }
            const token = yield* exchangeWebflowCode(
              cmsHttp,
              apps.webflow,
              code
            ).pipe(Effect.mapError(failed));
            const sites = yield* webflowSites(cmsHttp, token).pipe(
              Effect.mapError(failed)
            );
            const only = sites.length === 1 ? sites[0] : undefined;
            if (only) {
              return {
                connection: yield* persistConnection(auth, workspaceId, {
                  provider: "webflow",
                  name: only.name,
                  siteUrl: only.siteUrl,
                  siteId: only.id,
                  credential: token,
                  canPublish: true,
                }),
                sites: [],
              };
            }
            if (sites.length === 0) {
              return yield* invalid(
                "The Webflow authorization did not include a site",
                "connection"
              );
            }
            const encrypted = yield* cipher.encrypt(token).pipe(Effect.orDie);
            yield* sql`UPDATE cms_oauth_states SET encrypted_grant = ${encrypted.ciphertext} WHERE state_hash = ${stateHash}`.pipe(
              Effect.orDie
            );
            return {
              connection: null,
              sites: sites.map((site) => ({ id: site.id, name: site.name })),
            };
          }
        }
      });
      const destinationChoices = Effect.fn("ArticleService.destinationChoices")(
        function* (
          auth: AuthContext,
          workspaceId: string,
          id: string,
          query: CmsChoicesQuery
        ) {
          yield* authorize(auth, workspaceId, "accounts:write");
          yield* requireCmsEnabled();
          const row = yield* connection(workspaceId, id);
          const failed = () => unavailable(row.provider);
          if (
            (query.wixTerms !== undefined &&
              (row.provider !== "wix" || query.collectionId !== undefined)) ||
            (query.offset !== undefined && !query.wixTerms)
          ) {
            return yield* invalid(
              "Use Wix categories or tags with a Wix site and no Webflow collection",
              "wixTerms"
            );
          }
          switch (row.provider) {
            case "shopify": {
              const credential = parseShopifyCredential(
                yield* credentialFor(row)
              );
              if (!credential) {
                return yield* failed();
              }
              return {
                provider: "shopify" as const,
                blogs: yield* shopifyBlogs(
                  cmsHttp,
                  row.siteId ?? "",
                  credential.accessToken
                ).pipe(Effect.mapError(failed)),
              };
            }
            case "wix": {
              const token = yield* wixAccessToken(
                cmsHttp,
                apps.wix,
                yield* credentialFor(row)
              ).pipe(Effect.mapError(failed));
              if (query.wixTerms) {
                const ensureCurrent = Effect.gen(function* () {
                  yield* authorize(auth, workspaceId, "accounts:write");
                  const current = yield* connection(workspaceId, id);
                  if (
                    current.grantEpoch !== row.grantEpoch ||
                    current.siteId !== row.siteId ||
                    current.provider !== "wix"
                  ) {
                    return yield* conflict(
                      "The Wix connection changed. Reload its options."
                    );
                  }
                });
                yield* ensureCurrent;
                const terms = yield* wixTermPage(
                  cmsHttp,
                  token,
                  query.wixTerms,
                  query.offset ?? 0
                ).pipe(Effect.mapError(failed));
                yield* ensureCurrent;
                return { provider: "wix" as const, members: [], terms };
              }
              return {
                provider: "wix" as const,
                members: yield* wixMembers(cmsHttp, token).pipe(
                  Effect.mapError(failed)
                ),
              };
            }
            case "webflow": {
              const token = yield* credentialFor(row);
              const collections = yield* webflowCollections(
                cmsHttp,
                token,
                row.siteId ?? ""
              ).pipe(Effect.mapError(failed));
              const selected =
                query.collectionId === undefined
                  ? undefined
                  : collections.find(
                      (collection) => collection.id === query.collectionId
                    );
              if (query.collectionId !== undefined && !selected) {
                return yield* invalid(
                  "Choose a collection from this Webflow site",
                  "collectionId"
                );
              }
              return {
                provider: "webflow" as const,
                collections,
                fields: selected
                  ? (yield* webflowCollection(cmsHttp, token, selected.id).pipe(
                      Effect.mapError(failed)
                    )).fields
                  : [],
              };
            }
            default:
              return yield* invalid(
                "WordPress sites need no additional destination setup",
                "connection"
              );
          }
        }
      );
      const configureDestination = Effect.fn(
        "ArticleService.configureDestination"
      )(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string,
        input: CmsDestinationInput
      ) {
        yield* authorize(auth, workspaceId, "accounts:write");
        yield* requireCmsEnabled();
        const value = yield* decode(CmsDestinationInput, input);
        const row = yield* connection(workspaceId, id);
        if (value.provider !== row.provider) {
          return yield* invalid(
            "These settings are for a different provider",
            "provider"
          );
        }
        const failed = () => unavailable(row.provider);
        let settings: unknown;
        switch (value.provider) {
          case "shopify": {
            const credential = parseShopifyCredential(
              yield* credentialFor(row)
            );
            if (!credential) {
              return yield* failed();
            }
            const blog = yield* shopifyBlog(
              cmsHttp,
              row.siteId ?? "",
              credential.accessToken,
              value.blogId
            ).pipe(Effect.mapError(failed));
            if (!blog) {
              return yield* invalid("Choose a blog from this store", "blogId");
            }
            settings = {
              blogId: blog.id,
              blogTitle: blog.title,
              authorName: value.authorName.trim(),
            };
            break;
          }
          case "wix": {
            const token = yield* wixAccessToken(
              cmsHttp,
              apps.wix,
              yield* credentialFor(row)
            ).pipe(Effect.mapError(failed));
            const member = yield* wixMember(cmsHttp, token, value.memberId);
            if (!member) {
              return yield* invalid(
                "Choose an author who is a member of this site",
                "memberId"
              );
            }
            settings = { memberId: member.id, memberName: member.name };
            break;
          }
          default: {
            const token = yield* credentialFor(row);
            const collections = yield* webflowCollections(
              cmsHttp,
              token,
              row.siteId ?? ""
            ).pipe(Effect.mapError(failed));
            if (
              !collections.some(
                (collection) => collection.id === value.collectionId
              )
            ) {
              return yield* invalid(
                "Choose a collection from this Webflow site",
                "collectionId"
              );
            }
            const mapped = mapWebflowFields(
              yield* webflowCollection(cmsHttp, token, value.collectionId).pipe(
                Effect.mapError(failed)
              ),
              value
            );
            if (typeof mapped === "string") {
              return yield* invalid(mapped, "fields");
            }
            settings = mapped;
          }
        }
        // Validate against the provider outside the lock. The same account
        // lock used by publish and retry serializes selection with enqueue.
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.lock(workspaceId);
              const current = yield* connection(workspaceId, id);
              if (stableJson(current.settings) === stableJson(settings)) {
                return publicConnection(current);
              }
              if (
                stableJson(current.settings) !== stableJson(row.settings) ||
                current.connectedAt.getTime() !== row.connectedAt.getTime()
              ) {
                return yield* conflict(
                  "The CMS connection changed during setup. Refresh the destination before trying again."
                );
              }
              const previous =
                value.provider === "webflow"
                  ? decodeSettings(WebflowSettings, current.settings)
                  : undefined;
              const movingCollection =
                value.provider === "webflow" &&
                !!previous &&
                previous.collectionId !== value.collectionId;
              const [existing] = yield* sql<{ id: string }>`
            SELECT id FROM article_publications WHERE workspace_id=${workspaceId} AND connection_id=${id}
              AND (status IN ('queued','running','unknown') OR (${movingCollection} AND remote_id IS NOT NULL))
            LIMIT 1`;
              if (existing) {
                return yield* conflict(
                  movingCollection
                    ? "This collection has existing or pending publications. Use a separate destination for a different collection."
                    : "Cancel or resolve pending publications before changing this destination."
                );
              }
              const [updated] = yield* sql<ConnectionRow>`
            UPDATE cms_connections SET settings=${JSON.stringify(settings)}::jsonb
            WHERE id=${id} AND workspace_id=${workspaceId} AND disconnected_at IS NULL RETURNING *`;
              if (!updated) {
                return yield* new NotFoundError({
                  resource: "cms_connection",
                  message: "CMS connection not found",
                });
              }
              return publicConnection(updated);
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      const executePublication = Effect.fn("ArticleService.executePublication")(
        function* (workspaceId: string, publicationId: string) {
          const now = yield* DateTime.now;
          const claim = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* quota.lock(workspaceId);
                const rows = yield* sql<
                  PublicationRow & { resumeAt: Date | null }
                >`
                    SELECT p.*, r.revision_number,
                      CASE WHEN p.updated_at + ${publicationLease} > now()
                        THEN p.updated_at + ${publicationLease} END AS resume_at
                    FROM article_publications p JOIN article_revisions r ON r.id = p.revision_id
                    WHERE p.id = ${publicationId} AND p.workspace_id = ${workspaceId} FOR UPDATE OF p`;
                const publication = rows[0];
                if (
                  !publication ||
                  ["succeeded", "failed", "unknown", "cancelled"].includes(
                    publication.status
                  )
                ) {
                  return null;
                }
                if (
                  publication.scheduledAt.getTime() >
                  DateTime.toEpochMillis(now)
                ) {
                  return publication.scheduledAt.getTime();
                }
                if (publication.status === "running") {
                  // A redelivered job can overlap an active provider request.
                  // Recheck at expiry without extending the original lease.
                  if (publication.resumeAt) {
                    return publication.resumeAt.getTime();
                  }
                  yield* sql`UPDATE article_publications SET status = 'unknown', error = 'The previous attempt did not return a confirmed outcome. Check the site before taking further action.', updated_at = now() WHERE id = ${publicationId}`;
                  return null;
                }
                yield* sql`UPDATE article_publications SET status = 'running', updated_at = now() WHERE id = ${publicationId}`;
                return publication;
              })
            )
            .pipe(Effect.orDie);
          if (!claim) {
            return null;
          }
          if (typeof claim === "number") {
            return claim;
          }
          const requirePublisher = Effect.gen(function* () {
            yield* requireCmsEnabled();
            yield* authorize(
              {
                userId: claim.createdByUserId,
                credential: "session",
                scopes: "full",
              },
              workspaceId,
              "posts:write",
              true
            );
            yield* quota.requireActive(workspaceId);
          });
          const prepared = yield* Effect.gen(function* () {
            yield* requirePublisher;
            const destination = yield* connection(
              workspaceId,
              claim.connectionId
            );
            const provider = destinationOf(destination.provider);
            const revisions = yield* sql<{
              content: unknown;
            }>`SELECT content FROM article_revisions WHERE id = ${claim.revisionId} AND article_id = ${claim.articleId}`.pipe(
              Effect.orDie
            );
            const content = yield* decode(
              ArticleContent,
              revisions[0]?.content
            );
            if (
              optionsProvider(claim.options) !==
                connectionFamily(destination.provider) ||
              !isReady(destination) ||
              provider.validate(content, claim.options) !== null
            ) {
              return yield* invalid("The destination is no longer eligible");
            }
            if (claim.options.status !== "draft" && !destination.canPublish) {
              return yield* invalid("This account cannot publish");
            }
            return {
              provider,
              label: providerLabels[destination.provider],
              destination,
              connection: yield* destinationConnection(destination),
              content: yield* prepareContent(
                workspaceId,
                content,
                claim.options
              ),
            };
          }).pipe(Effect.result);
          if (prepared._tag === "Failure") {
            yield* sql`UPDATE article_publications SET status = 'failed', error = 'The selected revision, workspace access or CMS connection is no longer eligible. No remote request was sent.', updated_at = now() WHERE id = ${publicationId} AND status IN ('running','unknown')`.pipe(
              Effect.orDie
            );
            return null;
          }
          const {
            provider,
            label,
            connection: target,
            destination,
            content,
          } = prepared.success;
          const beforeWrite = Effect.gen(function* () {
            const eligible = yield* requirePublisher.pipe(Effect.result);
            const [current] = yield* sql<{ active: boolean }>`
              SELECT ${sameGrant(destination)} AS active
              FROM article_publications p
              WHERE p.id=${publicationId} AND p.workspace_id=${workspaceId}
                AND p.connection_id=${claim.connectionId} AND p.revision_id=${claim.revisionId}
                AND p.status='running' AND p.updated_at + ${publicationLease} > clock_timestamp()`.pipe(
              Effect.orDie
            );
            if (!current) {
              return yield* new CmsRequestError({
                outcome: "unknown",
                message:
                  "The publication claim ended. Check the site before taking further action.",
              });
            }
            if (eligible._tag === "Failure" || !current.active) {
              return yield* new CmsRequestError({
                outcome: "rejected",
                message:
                  "Publishing access or the CMS destination changed. Check the destination before retrying.",
              });
            }
          });
          const result = yield* provider
            .publish({
              connection: target,
              operation: claim.operation,
              remoteId: claim.remoteId,
              remoteLiveId: claim.remoteLiveId ?? null,
              options: claim.options,
              content,
              beforeWrite,
              checkpoint: (remoteId) =>
                Effect.gen(function* () {
                  // Keep a late draft ID for reconciliation, but never allow a
                  // second write after the claim expired or a review won.
                  const [saved] = yield* sql<{ status: string }>`
                  UPDATE article_publications
                  SET remote_id = ${remoteId}, updated_at = now(),
                      status = CASE WHEN status = 'running' AND updated_at + ${publicationLease} > clock_timestamp()
                        THEN 'running' ELSE 'unknown' END
                  WHERE id = ${publicationId} AND workspace_id = ${workspaceId}
                    AND status IN ('running','unknown') AND remote_id IS NULL
                  RETURNING status`.pipe(Effect.orDie);
                  if (saved?.status !== "running") {
                    return yield* new CmsRequestError({
                      outcome: "unknown",
                      message:
                        "Draft confirmation arrived after the publication claim ended. Check the site before publishing.",
                    });
                  }
                }),
            })
            .pipe(Effect.result);
          if (result._tag === "Failure") {
            yield* sql`UPDATE article_publications SET status = ${result.failure.outcome === "rejected" ? "failed" : "unknown"}, error = ${result.failure.message}, updated_at = now() WHERE id = ${publicationId} AND status IN ('running','unknown')`.pipe(
              Effect.orDie
            );
            return null;
          }
          const receipt = result.success;
          if (claim.remoteId !== null && claim.remoteId !== receipt.remoteId) {
            yield* sql`UPDATE article_publications SET status = 'unknown', error = ${`${label} returned a different remote identity for this update`}, updated_at = now() WHERE id = ${publicationId} AND status IN ('running','unknown')`.pipe(
              Effect.orDie
            );
            return null;
          }
          if (!receipt.statusMatches) {
            yield* sql`UPDATE article_publications SET status = 'unknown', remote_id = ${receipt.remoteId}, remote_url = ${receipt.remoteUrl}, remote_live_id = COALESCE(remote_live_id, ${receipt.remoteLiveId}), error = ${`${label} did not confirm the selected content, publication status or options. Check the remote post.`}, updated_at = now() WHERE id = ${publicationId} AND status IN ('running','unknown')`.pipe(
              Effect.orDie
            );
            return null;
          }
          yield* sql`UPDATE article_publications SET status = 'succeeded', remote_id = ${receipt.remoteId}, remote_url = ${receipt.remoteUrl}, remote_live_id = COALESCE(remote_live_id, ${receipt.remoteLiveId}), error = NULL, updated_at = now() WHERE id = ${publicationId} AND status IN ('running','unknown')`.pipe(
            Effect.orDie
          );
          return null;
        }
      );
      return ArticleService.of({
        list,
        get,
        create,
        save,
        publish,
        cancel,
        retry,
        reconcile,
        connections,
        connectWordPress,
        disconnect,
        beginWordPressCom,
        completeWordPressCom,
        beginAuthorization,
        completeAuthorization,
        destinationChoices,
        configureDestination,
        executePublication,
      });
    })
  );
}
