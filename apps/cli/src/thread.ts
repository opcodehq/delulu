import {
  decodeThreadFile,
  type ThreadsPostOptions,
  threadsReplyChoices,
} from "@delulu/client";
import { type Command, Option } from "commander";
import { readJsonObject } from "./content.js";
import { usageError } from "./runtime.js";

export function withThreadOptions(command: Command) {
  return command
    .option(
      "--thread-file <path>",
      "Ordered JSON segments for Threads, X or Bluesky. Use - for stdin"
    )
    .addOption(
      new Option(
        "--threads-replies <audience>",
        "Who can reply to each Threads post"
      ).choices([...threadsReplyChoices])
    )
    .option("--threads-topic <topic>", "Tag the first Threads post")
    .option(
      "--threads-preview <url>",
      "Attach a link to the first text-only Threads post"
    );
}
interface Options {
  threadsReplies?: ThreadsPostOptions["replyControl"];
  threadsTopic?: string;
  threadsPreview?: string;
  clearThreadsTopic?: boolean;
  clearThreadsPreview?: boolean;
}
export function threadsOptions(
  command: Options
): ThreadsPostOptions | undefined {
  const {
    threadsReplies,
    threadsTopic,
    threadsPreview,
    clearThreadsTopic,
    clearThreadsPreview,
  } = command;
  if (
    (clearThreadsTopic && threadsTopic !== undefined) ||
    (clearThreadsPreview && threadsPreview !== undefined)
  ) {
    throw usageError("Choose either a new Threads value or its clear flag");
  }
  if (
    threadsReplies === undefined &&
    threadsTopic === undefined &&
    threadsPreview === undefined &&
    !clearThreadsTopic &&
    !clearThreadsPreview
  ) {
    return;
  }
  return {
    replyControl: threadsReplies,
    topicTag: clearThreadsTopic ? null : threadsTopic,
    previewLink: clearThreadsPreview ? null : threadsPreview,
  };
}
export async function readThread(
  command: {
    threadFile?: string;
    file?: string;
    media: string[];
    alt?: readonly string[];
    coverFrame?: string;
    coverImage?: string;
    clearCover?: boolean;
    story?: boolean;
    article?: string;
    trialReel?: boolean;
  },
  caption?: string
) {
  if (command.threadFile === undefined) {
    return;
  }
  if (
    caption !== undefined ||
    command.file !== undefined ||
    command.media.length ||
    command.alt?.length ||
    command.coverFrame !== undefined ||
    command.coverImage !== undefined ||
    command.clearCover ||
    command.story ||
    command.article !== undefined ||
    command.trialReel
  ) {
    throw usageError(
      "Use --thread-file without a separate caption, media, cover, Story, Trial Reel or Article"
    );
  }
  const data = await readJsonObject(command.threadFile, "Thread");
  try {
    return decodeThreadFile(data);
  } catch {
    throw usageError(
      "Expected at least two ordered segments with text and optional workspace media IDs and alt text"
    );
  }
}
export function validateThreadTargets(
  accounts: readonly { platform: string }[]
) {
  if (
    !accounts.length ||
    accounts.some(
      (account) =>
        !["THREADS", "TWITTER", "BLUESKY"].includes(
          account.platform.toUpperCase()
        )
    )
  ) {
    throw usageError(
      "An ordered thread requires Threads, X or Bluesky accounts"
    );
  }
}
