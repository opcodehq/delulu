import type { SocialPublishInputType } from "@delulu/core/publishing/post";
import { z } from "zod";
import { validVideoId } from "./checkpoint";
import { youtubeData } from "./data";

export async function verifyPrivateYouTubeVideo(
  accessToken: string,
  channelId: string,
  videoId: string,
  input: SocialPublishInputType
) {
  const segment = input.content[0];
  const provider = input.providerSettings;
  if (
    !(validVideoId(videoId) && channelId && segment?.title?.trim()) ||
    provider?.type !== "YOUTUBE" ||
    provider.settings.privacy !== "PRIVATE"
  ) {
    throw new Error("Expected a private YouTube upload and saved receipt");
  }
  const settings = provider.settings;
  const result = await youtubeData(accessToken, "videos", {
    id: videoId,
    part: "snippet,status,contentDetails,paidProductPlacementDetails",
    fields:
      "items(id,snippet(channelId,title,description,tags,categoryId),status(uploadStatus,privacyStatus,selfDeclaredMadeForKids),contentDetails(hasCustomThumbnail),paidProductPlacementDetails(hasPaidProductPlacement))",
  });
  const parsed = z
    .object({
      items: z.tuple([
        z.object({
          id: z.literal(videoId),
          snippet: z.object({
            channelId: z.literal(channelId),
            title: z.literal(segment.title.trim()),
            description: z.literal(segment.text),
            tags: z.array(z.string()).optional(),
            categoryId: z.string().optional(),
          }),
          status: z.object({
            privacyStatus: z.literal("private"),
            uploadStatus: z.string(),
            selfDeclaredMadeForKids: z.literal(settings.madeForKids),
          }),
          contentDetails: z
            .object({ hasCustomThumbnail: z.boolean().optional() })
            .optional(),
          paidProductPlacementDetails: z
            .object({ hasPaidProductPlacement: z.boolean() })
            .optional(),
        }),
      ]),
    })
    .safeParse(result);
  if (!parsed.success) {
    throw new Error("YouTube receipt, channel, privacy or metadata mismatch");
  }
  const video = parsed.data.items[0];
  if (video.status.uploadStatus === "uploaded") {
    throw new Error(
      "YouTube is still processing. Recheck with the same run ID."
    );
  }
  if (video.status.uploadStatus !== "processed") {
    throw new Error("YouTube processing did not succeed");
  }
  if (
    JSON.stringify(video.snippet.tags ?? []) !==
      JSON.stringify(segment.tags ?? []) ||
    (settings.category && settings.category.id !== video.snippet.categoryId) ||
    (segment.media[0]?.thumbnailBucketUrl &&
      !video.contentDetails?.hasCustomThumbnail) ||
    (settings.hasPaidProductPlacement !== undefined &&
      settings.hasPaidProductPlacement !==
        video.paidProductPlacementDetails?.hasPaidProductPlacement)
  ) {
    throw new Error("YouTube tags, category, thumbnail or placement mismatch");
  }
}
