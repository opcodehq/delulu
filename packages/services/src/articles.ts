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
  type ArticlePublicationView,
  ArticleSave,
  type ArticleView,
  type CmsConnectionView,
  WordPressConnect,
} from "@delulu/core/domain/article";
import { ArticleContent, ContentUrl } from "@delulu/core/domain/content";
import { renderArticleHtml } from "@delulu/core/domain/content-renderer";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { EntitlementPolicy } from "./entitlements";
import { JobService } from "./jobs";
import { type ProductQuotaError, QuotaGuard } from "./quota";
import {
  normalizeWordPressSiteUrl,
  WordPressHttp,
  WordPressRequestError,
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
  provider: "wordpress_self_hosted" | "wordpress_com";
  name: string;
  siteUrl: string;
  siteId: string | null;
  encryptedCredentials: string;
  cipherVersion: "v1";
  canPublish: boolean;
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
const Receipt = Schema.Struct({
  id: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
  ),
  link: Schema.optional(ContentUrl),
  status: Schema.String,
});
const OAuthToken = Schema.Struct({
  access_token: Schema.String,
  blog_id: Schema.Union([Schema.String, Schema.Number]),
  blog_url: ContentUrl,
});
const remoteIdPattern = /^[1-9]\d*$/;
const trailingSlashPattern = /\/$/;
const publicConnection = (row: ConnectionRow): CmsConnectionView => ({
  id: row.id,
  workspaceId: row.workspaceId,
  provider: row.provider,
  name: row.name,
  siteUrl: row.siteUrl,
  canPublish: row.canPublish,
  connectedAt: row.connectedAt.toISOString(),
});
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
  error: row.error,
});
const invalid = (message: string, path = "article") =>
  new ValidationError({ message, issues: [{ path, message }] });
const conflict = (message: string) =>
  new ConflictError({ resource: "article", message });
const unavailable = () =>
  new ProviderUnavailableError({
    provider: "wordpress",
    message:
      "WordPress connection failed. Check the site and account permissions.",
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

export const WordPressOAuthConfig = Context.Reference<{
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
}>("@delulu/services/WordPressOAuthConfig", {
  defaultValue: () => ({ clientId: "", clientSecret: "", redirectUri: "" }),
});

export class ArticleService extends Context.Service<
  ArticleService,
  {
    readonly list: (
      auth: AuthContext,
      workspaceId: string
    ) => Effect.Effect<{ data: readonly ArticleView[] }, ArticleQuotaError>;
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
      const access = yield* WorkspaceAccessService;
      const cipher = yield* TokenCipher;
      const http = yield* WordPressHttp;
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
        content: typeof ArticleContent.Type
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
        const ids = [...new Set(imageBlocks.map((block) => block.media.id))];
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
          yield* sql`UPDATE article_publications SET status = 'unknown', error = 'Execution stopped without a confirmed outcome. Check the site before taking further action.', updated_at = now() WHERE workspace_id = ${workspaceId} AND article_id = ${articleId} AND status = 'running' AND updated_at < now() - interval '2 minutes'`.pipe(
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
        const rows =
          yield* sql<ConnectionRow>`SELECT * FROM cms_connections WHERE id = ${id} AND workspace_id = ${workspaceId} AND disconnected_at IS NULL`.pipe(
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
      const storeConnection = Effect.fn("ArticleService.storeConnection")(
        function* (
          auth: AuthContext,
          workspaceId: string,
          input: {
            provider: ConnectionRow["provider"];
            name: string;
            siteUrl: string;
            siteId: string | null;
            authorization: string;
          }
        ) {
          const capabilities = yield* http
            .request({ ...input, path: "users/me?context=edit", method: "GET" })
            .pipe(
              Effect.mapError(unavailable),
              Effect.flatMap((value) => decodeProvider(UserCapabilities, value))
            );
          if (!capabilities.capabilities.edit_posts) {
            return yield* invalid(
              "The WordPress account needs permission to edit posts",
              "connection"
            );
          }
          const encrypted = yield* cipher
            .encrypt(input.authorization)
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
                  ? yield* sql<ConnectionRow>`UPDATE cms_connections SET name = ${input.name}, site_url = ${input.siteUrl}, encrypted_credentials = ${encrypted.ciphertext}, cipher_version = ${encrypted.cipherVersion}, can_publish = ${Boolean(capabilities.capabilities.publish_posts)}, connected_at = now(), disconnected_at = NULL WHERE id = ${previous[0].id} RETURNING *`.pipe(
                      Effect.orDie
                    )
                  : yield* sql<ConnectionRow>`INSERT INTO cms_connections (id, workspace_id, provider, name, site_url, site_id, encrypted_credentials, cipher_version, can_publish) VALUES (${connectionId}, ${workspaceId}, ${input.provider}, ${input.name}, ${input.siteUrl}, ${input.siteId}, ${encrypted.ciphertext}, ${encrypted.cipherVersion}, ${Boolean(capabilities.capabilities.publish_posts)}) RETURNING *`.pipe(
                      Effect.orDie
                    );
                yield* quota.refreshConnections(workspaceId);
                return publicConnection(rows[0]!);
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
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
        workspaceId: string
      ) {
        yield* authorize(auth, workspaceId, "posts:read");
        const rows =
          yield* sql<ArticleRow>`SELECT a.*, r.content FROM articles a JOIN article_revisions r ON r.id = a.draft_revision_id WHERE a.workspace_id = ${workspaceId} ORDER BY a.updated_at DESC, a.id LIMIT 100`.pipe(
            Effect.orDie
          );
        if (rows.length === 0) {
          return { data: [] };
        }
        const ids = rows.map((row) => row.id);
        yield* sql`UPDATE article_publications SET status = 'unknown', error = 'Execution stopped without a confirmed outcome. Check the site before taking further action.', updated_at = now() WHERE workspace_id = ${workspaceId} AND article_id IN ${sql.in(ids)} AND status = 'running' AND updated_at < now() - interval '2 minutes'`.pipe(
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
              if (value.options.status !== "draft" && !destination.canPublish) {
                return yield* invalid(
                  "This WordPress account can save remote drafts but cannot publish posts",
                  "options.status"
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
              yield* sql`INSERT INTO article_publications (id, workspace_id, article_id, connection_id, revision_id, operation, options, idempotency_key, request_fingerprint, scheduled_at, remote_id, created_by_user_id) VALUES (${publicationId}, ${workspaceId}, ${id}, ${value.connectionId}, ${article.draftRevisionId}, ${value.operation}, ${JSON.stringify(value.options)}::jsonb, ${value.idempotencyKey}, ${fingerprint}, ${scheduledAt}, ${value.operation === "update" ? created!.remoteId : null}, ${auth.userId})`.pipe(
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
        remoteId: string
      ) {
        yield* authorize(auth, workspaceId, "posts:write", true);
        if (!remoteIdPattern.test(remoteId)) {
          return yield* invalid(
            "Enter the numeric WordPress post ID",
            "remoteId"
          );
        }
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
        if (
          publication.status !== "unknown" ||
          (publication.remoteId !== null && publication.remoteId !== remoteId)
        ) {
          return yield* conflict(
            "This publication cannot be reconciled with that remote post"
          );
        }
        const destination = yield* connection(
          workspaceId,
          publication.connectionId
        );
        const authorization = yield* cipher
          .decrypt({
            ciphertext: destination.encryptedCredentials,
            cipherVersion: destination.cipherVersion,
          })
          .pipe(Effect.orDie);
        const remoteSchema = Schema.Struct({
          id: Schema.Number,
          link: ContentUrl,
          title: Schema.Struct({ raw: Schema.String }),
          content: Schema.Struct({ raw: Schema.String }),
          status: Schema.String,
        });
        const remote = yield* http
          .request({
            siteUrl: destination.siteUrl,
            siteId: destination.siteId,
            authorization,
            method: "GET",
            path: `posts/${encodeURIComponent(remoteId)}?context=edit`,
          })
          .pipe(
            Effect.mapError(unavailable),
            Effect.flatMap((value) => decodeProvider(remoteSchema, value))
          );
        const revisions = yield* sql<{
          content: unknown;
        }>`SELECT content FROM article_revisions WHERE id = ${publication.revisionId}`.pipe(
          Effect.orDie
        );
        const content = yield* decode(ArticleContent, revisions[0]?.content);
        const assets = yield* assetUrls(workspaceId, content);
        if (
          String(remote.id) !== remoteId ||
          remote.title.raw !== content.title ||
          remote.content.raw !==
            renderArticleHtml(content.document, (mediaId) =>
              assets.get(mediaId)
            ) ||
          remote.status !== publication.options.status
        ) {
          return yield* conflict(
            "The remote post does not match this selected revision and publication status"
          );
        }
        yield* sql`UPDATE article_publications SET status = 'succeeded', remote_id = ${remoteId}, remote_url = ${remote.link}, error = NULL, updated_at = now() WHERE id = ${publicationId} AND status = 'unknown'`.pipe(
          Effect.orDie
        );
        return (yield* readPublications(workspaceId, id)).find(
          (item) => item.id === publicationId
        )!;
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
          yield* sql`INSERT INTO cms_oauth_states (state_hash, workspace_id, user_id, expires_at) VALUES (${stateHash}, ${workspaceId}, ${auth.userId}, now() + interval '10 minutes')`.pipe(
            Effect.orDie
          );
          const url = new URL(
            "https://public-api.wordpress.com/oauth2/authorize"
          );
          for (const [key, value] of Object.entries({
            client_id: oauth.clientId,
            redirect_uri: oauth.redirectUri,
            response_type: "code",
            scope: "posts media users",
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
        const states = yield* sql<{
          workspaceId: string;
        }>`UPDATE cms_oauth_states SET consumed_at = now() WHERE state_hash = ${stateHash} AND workspace_id = ${workspaceId} AND user_id = ${auth.userId} AND expires_at > now() AND consumed_at IS NULL RETURNING workspace_id`.pipe(
          Effect.orDie
        );
        if (!states[0]) {
          return yield* invalid(
            "This connection request expired or was already used. Start a new connection.",
            "state"
          );
        }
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
          Effect.mapError(unavailable),
          Effect.flatMap((value) => decodeProvider(OAuthToken, value))
        );
        return yield* storeConnection(auth, workspaceId, {
          provider: "wordpress_com",
          name: new URL(token.blog_url).hostname,
          siteUrl: token.blog_url.replace(trailingSlashPattern, ""),
          siteId: String(token.blog_id),
          authorization: `Bearer ${token.access_token}`,
        });
      });
      const executePublication = Effect.fn("ArticleService.executePublication")(
        function* (workspaceId: string, publicationId: string) {
          const now = yield* DateTime.now;
          const claim = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* quota.lock(workspaceId);
                const rows =
                  yield* sql<PublicationRow>`SELECT p.*, r.revision_number FROM article_publications p JOIN article_revisions r ON r.id = p.revision_id WHERE p.id = ${publicationId} AND p.workspace_id = ${workspaceId} FOR UPDATE OF p`;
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
          const prepared = yield* Effect.gen(function* () {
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
            const destination = yield* connection(
              workspaceId,
              claim.connectionId
            );
            const revisions = yield* sql<{
              content: unknown;
            }>`SELECT content FROM article_revisions WHERE id = ${claim.revisionId} AND article_id = ${claim.articleId}`.pipe(
              Effect.orDie
            );
            const content = yield* decode(
              ArticleContent,
              revisions[0]?.content
            );
            const assets = yield* assetUrls(workspaceId, content);
            if (claim.options.status !== "draft" && !destination.canPublish) {
              return yield* invalid(
                "This WordPress account cannot publish posts"
              );
            }
            const authorization = yield* cipher
              .decrypt({
                ciphertext: destination.encryptedCredentials,
                cipherVersion: destination.cipherVersion,
              })
              .pipe(
                Effect.mapError(() =>
                  invalid("Reconnect the WordPress account")
                )
              );
            return {
              destination,
              authorization,
              body: {
                title: content.title,
                content: renderArticleHtml(content.document, (mediaId) =>
                  assets.get(mediaId)
                ),
                excerpt: content.summary ?? "",
                ...claim.options,
              },
            };
          }).pipe(Effect.result);
          if (prepared._tag === "Failure") {
            yield* sql`UPDATE article_publications SET status = 'failed', error = 'The selected revision, workspace access or WordPress connection is no longer eligible. No remote request was sent.', updated_at = now() WHERE id = ${publicationId} AND status IN ('running','unknown')`.pipe(
              Effect.orDie
            );
            return null;
          }
          const { destination, authorization, body } = prepared.success;
          const result = yield* http
            .request({
              siteUrl: destination.siteUrl,
              siteId: destination.siteId,
              authorization,
              method: "POST",
              path:
                claim.operation === "update"
                  ? `posts/${encodeURIComponent(claim.remoteId!)}`
                  : "posts",
              body,
            })
            .pipe(
              Effect.flatMap((value) =>
                Schema.decodeUnknownEffect(Receipt)(value).pipe(
                  Effect.mapError(
                    () =>
                      new WordPressRequestError({
                        message:
                          "WordPress returned an unconfirmed publication receipt",
                        outcome: "unknown",
                      })
                  )
                )
              ),
              Effect.result
            );
          if (result._tag === "Failure") {
            yield* sql`UPDATE article_publications SET status = ${result.failure.outcome === "rejected" ? "failed" : "unknown"}, error = ${result.failure.message}, updated_at = now() WHERE id = ${publicationId} AND status IN ('running','unknown')`.pipe(
              Effect.orDie
            );
            return null;
          }
          if (
            claim.remoteId !== null &&
            claim.remoteId !== String(result.success.id)
          ) {
            yield* sql`UPDATE article_publications SET status = 'unknown', error = 'WordPress returned a different remote identity for this update', updated_at = now() WHERE id = ${publicationId}`.pipe(
              Effect.orDie
            );
            return null;
          }
          if (result.success.status !== claim.options.status) {
            yield* sql`UPDATE article_publications SET status = 'unknown', remote_id = ${String(result.success.id)}, remote_url = ${result.success.link ?? null}, error = 'WordPress saved a different publication status than requested. Check the remote post.', updated_at = now() WHERE id = ${publicationId} AND status IN ('running','unknown')`.pipe(
              Effect.orDie
            );
            return null;
          }
          yield* sql`UPDATE article_publications SET status = 'succeeded', remote_id = ${String(result.success.id)}, remote_url = ${result.success.link ?? null}, error = NULL, updated_at = now() WHERE id = ${publicationId} AND status IN ('running','unknown')`.pipe(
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
        executePublication,
      });
    })
  );
}
