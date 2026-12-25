import type { TikTokSettings } from "@delulu/core/publishing/post";
import { z } from "zod";
import type { Actor } from "./content.ts";

export const tikTokAudiences = {
  PUBLIC_TO_EVERYONE: "Everyone",
  MUTUAL_FOLLOW_FRIENDS: "Friends",
  FOLLOWER_OF_CREATOR: "Followers",
  SELF_ONLY: "Only me",
} as const satisfies Record<TikTokSettings["privacy"], string>;
export type TikTokAudience = keyof typeof tikTokAudiences;

export const sendRequest = z
  .object({
    /** Made once per attempt, so repeating a lost request cannot post twice. */
    id: z.string().uuid(),
    mode: z.enum(["draft", "publish_now", "schedule"]),
    accountIds: z.array(z.string().min(1)).min(1).max(30),
    text: z.string().max(65_000),
    mediaIds: z.array(z.string().min(1)).max(20),
    scheduledAt: z.string().datetime().optional(),
    tikTokAudience: z
      .enum(
        Object.keys(tikTokAudiences) as [TikTokAudience, ...TikTokAudience[]]
      )
      .optional(),
  })
  .strict()
  .refine((value) => value.text.trim() || value.mediaIds.length > 0, {
    message: "Add some text or media first",
  })
  .refine(
    (value) =>
      (value.mode === "schedule") === (value.scheduledAt !== undefined),
    { message: "Pick a time to schedule this post" }
  );
export type SendRequest = z.infer<typeof sendRequest>;

export interface DeluluAccount {
  readonly id: string;
  readonly platform: string;
  readonly name: string;
  readonly image: string | null;
}

export interface DeluluMedia {
  readonly id: string;
  readonly url: string;
  readonly type: "image" | "video" | "document";
  readonly thumbnail: string | null;
  readonly createdAt: string;
}
export interface DeluluMediaPage {
  readonly data: readonly DeluluMedia[];
  readonly nextOffset: number | null;
}

export type PostStatus =
  | "draft"
  | "pending_review"
  | "changes_requested"
  | "scheduled"
  | "publishing"
  | "published"
  | "partially_failed"
  | "failed";

export interface DeliveryTarget {
  readonly platform: string;
  readonly name: string;
  readonly status: "pending" | "publishing" | "published" | "failed";
  readonly url: string | null;
  readonly error: string | null;
}

export interface Delivery {
  readonly id: string;
  readonly contentId: string;
  /** Unconfirmed: Delulu may or may not have received the request. */
  readonly state: "unconfirmed" | "accepted" | "rejected" | "dismissed";
  readonly postId: string | null;
  readonly postUrl: string | null;
  readonly postStatus: PostStatus | null;
  readonly targets: readonly DeliveryTarget[];
  readonly scheduledAt: number | null;
  readonly error: string | null;
  readonly sentBy: Actor;
  readonly createdAt: number;
}

/** Statuses that can still change without anyone acting in this app. */
export const isSettled = (delivery: Delivery) =>
  delivery.state !== "accepted" ||
  delivery.postStatus === "published" ||
  delivery.postStatus === "partially_failed" ||
  delivery.postStatus === "failed";
