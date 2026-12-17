import { Schema } from "effect";
import { MediaRef, PostContent } from "./post-group";

export const ContentUrl = Schema.String.check(
  Schema.makeFilter((value) => {
    try {
      const url = new URL(value);
      return (
        ((url.protocol === "https:" || url.protocol === "http:") &&
          !url.username &&
          !url.password) ||
        "Use an absolute HTTP(S) URL without credentials"
      );
    } catch {
      return "Use an absolute HTTP(S) URL without credentials";
    }
  })
);

export const ArticleInline = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("text"),
    text: Schema.String,
    marks: Schema.optional(
      Schema.Array(Schema.Literals(["bold", "italic", "code"]))
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("link"),
    text: Schema.String,
    href: ContentUrl,
  }),
]);

export const ArticleBlock = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("paragraph"),
    children: Schema.Array(ArticleInline),
  }),
  Schema.Struct({
    type: Schema.Literal("heading"),
    level: Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 1, maximum: 6 })
    ),
    children: Schema.Array(ArticleInline),
  }),
  Schema.Struct({
    type: Schema.Literal("quote"),
    children: Schema.Array(ArticleInline),
  }),
  Schema.Struct({
    type: Schema.Literal("list"),
    ordered: Schema.Boolean,
    items: Schema.Array(Schema.Array(ArticleInline)),
  }),
  Schema.Struct({ type: Schema.Literal("code"), text: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("image"),
    media: MediaRef,
    caption: Schema.optional(Schema.String),
  }),
]);

export const ArticleDocument = Schema.Struct({
  version: Schema.Literal(1),
  blocks: Schema.Array(ArticleBlock),
});
export type ArticleDocument = typeof ArticleDocument.Type;

export const ArticleContent = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1), Schema.isPattern(/\S/)),
  summary: Schema.optional(Schema.String),
  document: ArticleDocument,
});

/**
 * Authored channel message. The body declares its formatting dialect; ordered
 * attachments are media references; a reply names another channel message and
 * is resolved per destination to that message's confirmed remote identity.
 * Destination-specific limits are enforced when a send is requested.
 */
export const ChannelMessageContent = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(40_000)),
  format: Schema.Literals(["plain_text", "markdown"]),
  media: Schema.Array(MediaRef).check(Schema.isMaxLength(10)),
  replyToMessageId: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100))
  ),
});

export const AdCreativeContent = Schema.Struct({
  headline: Schema.String,
  text: Schema.String,
  media: Schema.Array(MediaRef),
  destinationUrl: Schema.optional(ContentUrl),
});

export const ContentPayload = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("social"),
    schemaVersion: Schema.Literal(1),
    content: PostContent,
  }),
  Schema.Struct({
    kind: Schema.Literal("article"),
    schemaVersion: Schema.Literal(1),
    content: ArticleContent,
  }),
  Schema.Struct({
    kind: Schema.Literal("channel_message"),
    schemaVersion: Schema.Literal(1),
    content: ChannelMessageContent,
  }),
  Schema.Struct({
    kind: Schema.Literal("ad_creative"),
    schemaVersion: Schema.Literal(1),
    content: AdCreativeContent,
  }),
]);
export type ContentPayload = typeof ContentPayload.Type;

const decodePayload = Schema.decodeUnknownSync(ContentPayload);
export const decodeContentPayload = (value: unknown): ContentPayload =>
  decodePayload(value, { onExcessProperty: "error" });
