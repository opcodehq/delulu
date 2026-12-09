import { Schema } from "effect";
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
export const WordPressOptions = Schema.Struct({
  status: Schema.Literals(["draft", "publish", "private"]),
  slug: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  categories: Schema.optional(Schema.Array(Version)),
  tags: Schema.optional(Schema.Array(Version)),
});
export const ArticlePublicationCommand = Schema.Struct({
  expectedVersion: Version,
  connectionId: Schema.String,
  operation: Schema.Literals(["create", "update"]),
  options: WordPressOptions,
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
  options: WordPressOptions,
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
  provider: Schema.Literals(["wordpress_self_hosted", "wordpress_com"]),
  name: Schema.String,
  siteUrl: Schema.String,
  canPublish: Schema.Boolean,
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
