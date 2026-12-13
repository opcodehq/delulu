import { type ApiClient, runEffect, videoCoverIssue } from "@delulu/client";
import type { PreparedOperation } from "./operation-journal.js";
import { usageError } from "./runtime.js";
import { addMedia } from "./upload.js";

interface Cover {
  image?: string;
  frame?: number;
  clear?: boolean;
}
const seconds = /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/;
export function videoCoverOptions(command: {
  coverFrame?: string;
  coverImage?: string;
  clearCover?: boolean;
  story?: boolean;
}): Cover | undefined {
  const { coverFrame, coverImage, clearCover } = command;
  if (coverFrame === undefined && coverImage === undefined) {
    return clearCover ? { clear: true } : undefined;
  }
  if (clearCover || command.story) {
    throw usageError(
      "Do not combine a video cover with --clear-cover or --story"
    );
  }
  if (
    coverFrame !== undefined &&
    !(
      seconds.test(coverFrame) &&
      Number.isSafeInteger(Math.floor(Number(coverFrame) * 1000))
    )
  ) {
    throw usageError(
      "--cover-frame requires nonnegative seconds, for example 0 or 1.25"
    );
  }
  if (coverImage !== undefined && !coverImage.trim()) {
    throw usageError("--cover-image requires a media ID, URL or file");
  }
  return {
    frame: coverFrame === undefined ? undefined : Number(coverFrame),
    image: coverImage,
  };
}

export function validateCoverTargets(
  cover: Cover,
  accounts: readonly { platform: string }[],
  count: number
) {
  if (count !== 1) {
    throw usageError("Choose exactly one video to set or remove its cover");
  }
  const platforms = new Set(
    accounts.map((account) => account.platform.toUpperCase())
  );
  const supportsBoth = platforms.has("INSTAGRAM") || platforms.has("PINTEREST");
  if (
    cover.image &&
    !(supportsBoth || platforms.has("YOUTUBE") || platforms.has("LINKEDIN"))
  ) {
    throw usageError(
      "--cover-image requires Instagram, LinkedIn, Pinterest or YouTube"
    );
  }
  if (
    cover.frame !== undefined &&
    !(platforms.has("TIKTOK") || (supportsBoth && !cover.image))
  ) {
    throw usageError(
      "Choose a frame for TikTok, Instagram or Pinterest. With an image, the frame is only used by TikTok."
    );
  }
}

export async function prepareVideoCover(
  client: ApiClient,
  workspaceId: string,
  id: string,
  cover: Cover,
  operation: PreparedOperation
) {
  if (cover.clear) {
    return { id, clearCover: true };
  }
  const read = async (mediaId: string) => {
    const row = await runEffect(
      client.media.get({ params: { workspaceId, id: mediaId } })
    );
    if (row.id !== mediaId || row.status !== "ready") {
      throw usageError("Choose ready media in this workspace");
    }
    return row;
  };
  const video = await read(id);
  const assets = new Map([[id, video]]);
  if (video.mediaType.toLowerCase() !== "video") {
    throw usageError(
      "Choose a ready video from this workspace before setting a cover"
    );
  }
  const issue = videoCoverIssue(
    { id, thumbnailTimestamp: cover.frame },
    assets
  );
  if (issue) {
    throw usageError(issue);
  }
  const thumbnailMediaId = cover.image
    ? await addMedia({
        client,
        workspaceId,
        source: cover.image,
        operation,
        slot: "cover",
      })
    : undefined;
  if (thumbnailMediaId) {
    assets.set(thumbnailMediaId, await read(thumbnailMediaId));
  }
  const reference = {
    id,
    ...(cover.frame === undefined ? {} : { thumbnailTimestamp: cover.frame }),
    ...(thumbnailMediaId === undefined ? {} : { thumbnailMediaId }),
  };
  const error = videoCoverIssue(reference, assets);
  if (error) {
    throw usageError(error);
  }
  return reference;
}
