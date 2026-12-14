import type { YouTubeSettings } from "@delulu/core/publishing/post";

export const youtubeVisibility = {
  PUBLIC: "Public",
  UNLISTED: "Unlisted",
  PRIVATE: "Private",
} satisfies Record<YouTubeSettings["privacy"], string>;
