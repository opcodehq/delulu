import { MediaId } from "@delulu/core";
import {
  threadsPreviewIssue,
  type threadsReplyChoices,
  threadsTopicIssue,
} from "@delulu/core/publishing/threads";
import { Schema } from "effect";
import { decode } from "./command-input.js";
import type { SimplePostConnection, SimplePostSegment } from "./post-write.js";

export { threadsReplyChoices } from "@delulu/core/publishing/threads";
export interface ThreadsPostOptions {
  readonly replyControl?: (typeof threadsReplyChoices)[number];
  readonly topicTag?: string | null;
  readonly previewLink?: string | null;
}

// Thread files can reference workspace media, never local paths or remote imports.
const threadFile = Schema.Struct({
  segments: Schema.Array(
    Schema.Struct({
      text: Schema.String,
      media: Schema.optional(
        Schema.Array(
          Schema.Struct({
            id: MediaId,
            altText: Schema.optional(Schema.String),
          })
        )
      ),
    })
  ).check(Schema.isMinLength(2)),
});

export function decodeThreadFile(input: unknown): readonly SimplePostSegment[] {
  const { segments } = decode(threadFile, input, "thread file");
  if (segments.some((s) => !(s.text.trim() || s.media?.length))) {
    throw new Error("Every thread segment needs text or media");
  }
  // Omission preserves prior media during edits. An explicit empty array clears it.
  return segments;
}

export function applyThreadsOptions(
  connections: readonly SimplePostConnection[],
  options: ThreadsPostOptions | undefined
): SimplePostConnection[] {
  const selected = (c: SimplePostConnection) =>
    c.platform.toUpperCase() === "THREADS";
  if (!options) {
    return [...connections];
  }
  if (!connections.some(selected)) {
    throw new Error("Select a Threads account for Threads options");
  }
  return connections.map((connection) => {
    if (!selected(connection)) {
      return connection;
    }
    const saved =
      connection.settings?.platform === "THREADS"
        ? connection.settings.values
        : undefined;
    const replyControl =
      options.replyControl ?? saved?.replyControl ?? "everyone";
    const topicTag =
      options.topicTag === undefined
        ? saved?.topicTag
        : (options.topicTag ?? undefined);
    const previewLink =
      options.previewLink === undefined
        ? saved?.previewLink
        : (options.previewLink ?? undefined);
    const issue =
      threadsTopicIssue(topicTag) ?? threadsPreviewIssue(previewLink);
    if (issue) {
      throw new Error(issue);
    }
    return {
      ...connection,
      settings: {
        platform: "THREADS",
        values: {
          replyControl,
          ...(topicTag ? { topicTag } : {}),
          ...(previewLink ? { previewLink } : {}),
        },
      },
    };
  });
}

export function checkThreadsPreview(
  connection: SimplePostConnection,
  hasMedia: boolean
) {
  if (connection.settings?.platform === "THREADS") {
    const issue = threadsPreviewIssue(
      connection.settings.values.previewLink,
      hasMedia
    );
    if (issue) {
      throw new Error(issue);
    }
  }
}
