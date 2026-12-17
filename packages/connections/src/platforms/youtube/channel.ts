import { z } from "zod";
import { youtubeData } from "./data";

const image = z.object({ url: z.string() }).optional();
const channels = z.object({
  items: z
    .array(
      z.object({
        id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
        snippet: z
          .object({
            title: z.string().trim().min(1),
            customUrl: z.string().optional(),
            thumbnails: z
              .object({ default: image, medium: image, high: image })
              .optional(),
          })
          .optional(),
      })
    )
    .length(1),
  pageInfo: z.object({ totalResults: z.literal(1) }).optional(),
  nextPageToken: z.never().optional(),
});

// Uploads use the channel behind the token. Never infer that channel from
// the first entry on an ambiguous or incomplete page.
export async function ownedChannel(
  accessToken: string,
  includeProfile = false
) {
  const data = await youtubeData(accessToken, "channels", {
    mine: "true",
    maxResults: "2",
    part: includeProfile ? "snippet" : "id",
    fields: includeProfile
      ? "items(id,snippet(title,customUrl,thumbnails)),pageInfo(totalResults),nextPageToken"
      : "items(id),pageInfo(totalResults),nextPageToken",
  });
  return channels.safeParse(data).data?.items[0];
}
