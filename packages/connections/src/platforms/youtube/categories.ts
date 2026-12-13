import {
  youtubeCategoryIdPattern,
  youtubeRegionPattern,
} from "@delulu/core/publishing/youtube";
import { z } from "zod";
import { invalidMedia, networkError } from "../../errors";
import { PROVIDER } from "./constants";
import { youtubeData } from "./data";

const categories = z.object({
  items: z
    .array(
      z.object({
        id: z.string().regex(youtubeCategoryIdPattern),
        snippet: z.object({
          assignable: z.boolean(),
          title: z.string().trim().min(1).max(256),
        }),
      })
    )
    .max(250),
  nextPageToken: z.never().optional(),
});

export async function youtubeCategories(
  accessToken: string,
  regionCode: string
) {
  if (!youtubeRegionPattern.test(regionCode)) {
    throw invalidMedia(PROVIDER, "Enter a two-letter country code");
  }
  const data = await youtubeData(accessToken, "videoCategories", {
    part: "snippet",
    regionCode,
    fields: "items(id,snippet(title,assignable))",
  });
  const result = categories.safeParse(data).data;
  if (
    !result ||
    new Set(result.items.map((item) => item.id)).size !== result.items.length
  ) {
    throw networkError(PROVIDER, "category lookup");
  }
  return result.items
    .filter((item) => item.snippet.assignable)
    .map((item) => ({ id: item.id, title: item.snippet.title }));
}
