import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  linkedInAudiences,
  linkedInPollDurations,
  linkedInPollLimits,
  promotionContentValues,
  threadsReplyChoices,
  tikTokPrivacyValues,
  twitterReplyChoices,
  xPollLimits,
} from "../api-client.ts";
import { type ClientSource, resolveClient } from "../tool-client.ts";

const snapchatLocale = z
  .string()
  .describe(
    "Language and region for selected Snapchat Spotlight targets, such as fr_CA"
  )
  .optional();
const pinterest = z
  .object({
    boardId: z.string().optional(),
    boardSectionId: z.string().nullable().optional(),
    destinationLink: z.string().nullable().optional(),
  })
  .strict()
  .optional()
  .describe(
    "One Pinterest target. Use list_pinterest_destinations for IDs. Changing boards clears the old section. Null removes a section or link."
  );
const linkCard = z
  .object({
    uri: z.string(),
    title: z.string(),
    description: z.string().optional(),
  })
  .strict()
  .nullable()
  .optional();
const linkedin = z
  .object({
    visibility: z.enum(linkedInAudiences).optional(),
    mentions: z
      .array(
        z.strictObject({
          start: z.number().int().nonnegative(),
          name: z.string().min(1),
          urn: z.string(),
        })
      )
      .min(1)
      .nullable()
      .optional()
      .describe(
        "Ordered LinkedIn person or organization mentions. Use exact caption names and zero-based UTF-16 start offsets. Null clears all mentions."
      ),
    disableResharing: z.boolean().optional(),
    reshareOf: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Original LinkedIn share or ugcPost URN. Use commentary without attachments, a card or a poll. Null removes the reshare."
      ),
    poll: z
      .strictObject({
        question: z.string(),
        options: z
          .array(z.string())
          .min(linkedInPollLimits.minChoices)
          .max(linkedInPollLimits.maxChoices),
        duration: z.enum(linkedInPollDurations),
      })
      .nullable()
      .optional()
      .describe(
        "LinkedIn poll without media or a card. The author or Page admins can see individual votes. Avoid sensitive questions. Null removes the poll."
      ),
    card: linkCard.describe(
      "LinkedIn article URL and title, optional description and one attached image as thumbnail. Null removes the card."
    ),
  })
  .strict()
  .optional()
  .describe(
    "Apply only to LinkedIn. LOGGED_IN and CONNECTIONS require a member account. Pages require PUBLIC."
  );
const tiktok = z
  .object({
    privacy: z.enum(tikTokPrivacyValues).optional(),
    allowComments: z.boolean().optional(),
    allowDuet: z.boolean().optional(),
    allowStitch: z.boolean().optional(),
    promotionContent: z.enum(promotionContentValues).optional(),
    isAigc: z.boolean().optional(),
  })
  .strict()
  .optional()
  .describe(
    "Use get_tiktok_creator and ask for a privacy choice on new TikTok targets. Enable comments, Duet and Stitch only on request. SELF promotes your brand, PAID another brand, BOTH both brands."
  );
const youtube = z
  .object({
    privacy: z.enum(["PUBLIC", "PRIVATE", "UNLISTED"]).optional(),
    madeForKids: z.boolean().optional(),
    containsSyntheticMedia: z.boolean().optional(),
    hasPaidProductPlacement: z
      .boolean()
      .nullable()
      .optional()
      .describe(
        "True or false declares paid placement. Null clears the draft declaration."
      ),
    category: z
      .object({ id: z.string(), regionCode: z.string() })
      .strict()
      .nullable()
      .optional()
      .describe(
        "Category ID and two-letter country code. Null restores the YouTube default."
      ),
  })
  .strict()
  .optional()
  .describe("Apply only to selected YouTube channels");
const submissionKey = /^\S+$/;
const attachment = z
  .object({
    id: z.string().describe("Completed workspace media ID"),
    altText: z.string().optional(),
    thumbnailMediaId: z
      .string()
      .optional()
      .describe(
        "Ready cover image ID in the same workspace. Include the frame too when sharing a video with TikTok."
      ),
    thumbnailTimestamp: z
      .number()
      .nonnegative()
      .optional()
      .describe(
        "Video frame time in seconds, including zero. Selecting a cover replaces the prior image and frame."
      ),
  })
  .strict();
const segment = z.object({
  order: z.number(),
  name: z.string(),
  text: z.string(),
  title: z.string().optional(),
  tags: z.array(z.string()).optional(),
  media: z.array(attachment).optional(),
});
const content = z.array(segment).min(1).describe("Segments in delivery order.");
const editedContent = z
  .array(
    segment.extend({
      media: z
        .array(
          attachment.extend({
            clearCover: z
              .boolean()
              .optional()
              .describe(
                "Remove the saved cover image and frame. Omit all cover fields to preserve them."
              ),
          })
        )
        .optional(),
    })
  )
  .min(1)
  .describe(
    "Segments in delivery order. Omit media to keep existing attachments when editing."
  );

const blueskyCard = linkCard.describe(
  "Bluesky link card for a first segment without attachments. Null clears the saved card."
);
const blueskyReference = z
  .object({ kind: z.enum(["quote", "reply"]), link: z.string().max(1500) })
  .strict()
  .nullable()
  .optional()
  .describe(
    "Reference a public Bluesky post by bsky.app link or AT URI. Null clears an existing reference."
  );
const farcasterChannel = z
  .string()
  .trim()
  .min(1)
  .nullable()
  .optional()
  .describe(
    "Farcaster channel ID. Omit to preserve the selection or use null for the home feed."
  );
const blueskyLanguages = z
  .array(z.string())
  .min(1)
  .max(3)
  .optional()
  .describe(
    "One to three distinct language tags for Bluesky posts, such as en or pt-BR"
  );
const threads = z
  .object({
    replyControl: z.enum(threadsReplyChoices).optional(),
    topicTag: z.string().nullable().optional(),
    previewLink: z.string().nullable().optional(),
  })
  .strict()
  .optional()
  .describe(
    "Threads accounts only. Reply audience applies to every segment. Topic and link apply to the first post. Null clears an optional field."
  );
const xOptions = z
  .object({
    poll: z
      .object({
        options: z
          .array(z.string())
          .min(xPollLimits.minChoices)
          .max(xPollLimits.maxChoices),
        durationMinutes: z
          .number()
          .int()
          .min(xPollLimits.minMinutes)
          .max(xPollLimits.maxMinutes),
      })
      .strict()
      .nullable()
      .optional()
      .describe(
        "Poll on the first X post. Use 2–4 choices of 1–25 characters without media, quotes or Articles. Null removes the saved poll."
      ),
    replyToPost: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Reply to an X post ID or URL with the first segment. Self-serve accounts require a mention or quote by the author. Null clears the parent."
      ),
    quotePost: z
      .string()
      .optional()
      .describe("X post URL or numeric ID to quote from the first post"),
    replyRestriction: z
      .enum(twitterReplyChoices)
      .optional()
      .describe("Who can reply to the X post"),
    articleTitle: z
      .string()
      .max(100)
      .optional()
      .describe(
        "Publish a native X Article with this title. The content becomes the Article body and the first image its cover; quotes and reply limits do not apply."
      ),
  })
  .optional()
  .describe("X (Twitter) options. Applied only to selected X accounts.");

export function registerPostTools(server: McpServer, client: ClientSource) {
  server.tool(
    "list_posts",
    "List posts with optional status filter",
    {
      status: z
        .enum([
          "draft",
          "pending_review",
          "changes_requested",
          "scheduled",
          "publishing",
          "published",
          "partially_failed",
          "failed",
          "SAVED",
          "PUBLISHED",
          "SCHEDULED",
          "FAILED",
          "PROCESSING",
        ])
        .optional()
        .describe("Filter by post status"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Number of posts to return (max 100)"),
      cursor: z.string().optional().describe("Pagination cursor"),
      workspaceId: z.string().optional().describe("Workspace ID"),
    },
    async (params, extra) => {
      const status =
        params.status === "SAVED"
          ? "draft"
          : params.status === "PROCESSING"
            ? "publishing"
            : params.status?.toLowerCase();
      const result = await resolveClient(client, extra, "posts:read").listPosts(
        { ...params, status }
      );
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    }
  );

  server.tool(
    "get_post",
    "Get a single post by ID",
    {
      id: z.string().describe("Post ID"),
      workspaceId: z.string().optional().describe("Workspace ID"),
    },
    async (params, extra) => {
      const result = await resolveClient(client, extra, "posts:read").getPost(
        params.id,
        params.workspaceId
      );
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    }
  );

  server.tool(
    "get_delivery",
    "Read one post target for its selected revision with posts:read. Set includeMetrics for matching seven-day insights with stats:read. Null metrics do not mean zero.",
    {
      workspaceId: z.string().min(1).optional(),
      postId: z.string().min(1),
      revisionId: z.string().min(1),
      targetId: z.string().min(1),
      includeMetrics: z.boolean().default(false),
    },
    async (params, extra) => {
      const api = resolveClient(client, extra, "posts:read");
      if (params.includeMetrics) {
        resolveClient(client, extra, "stats:read");
      }
      const delivery = await api.getDelivery(params);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(delivery) }],
      };
    }
  );

  server.tool(
    "get_post_review",
    "Get the current review or null. Compare revisionId with the revision saved at submission.",
    { postId: z.string().min(1), workspaceId: z.string().optional() },
    async ({ postId, workspaceId }, extra) => {
      const review = await resolveClient(
        client,
        extra,
        "reviews:read"
      ).getPostReview(postId, workspaceId);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(review) }],
      };
    }
  );

  server.tool(
    "preview_post_review",
    "Preview only the selected deliveries of a pending review. Requires reviews:read and posts:read.",
    {
      postId: z.string().min(1),
      workspaceId: z.string().optional(),
      expectedRevisionId: z.string().min(1).optional(),
    },
    async ({ postId, workspaceId, expectedRevisionId }, extra) => {
      resolveClient(client, extra, "reviews:read");
      const preview = await resolveClient(
        client,
        extra,
        "posts:read"
      ).previewPostReview(postId, workspaceId, expectedRevisionId);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(preview) }],
      };
    }
  );

  const createFields = {
    idempotencyKey: z
      .string()
      .min(1)
      .max(100)
      .regex(submissionKey)
      .optional()
      .describe(
        "Unique submission key within this workspace. Use the same key after a lost response."
      ),
    content,
    socialProviderIds: z
      .array(z.string())
      .default([])
      .describe("IDs of social accounts to post to"),
    scheduledAt: z
      .number()
      .optional()
      .describe("Unix timestamp for scheduling"),
    privacyStatus: z
      .enum(["PUBLIC", "PRIVATE", "UNLISTED"])
      .optional()
      .describe("Privacy setting"),
    workspaceId: z.string().optional().describe("Workspace ID"),
    intent: z
      .enum(["draft", "schedule", "publish_now"])
      .default("draft")
      .describe("Explicit post delivery intent"),
    story: z
      .boolean()
      .optional()
      .describe(
        "Story only on Facebook Pages or Instagram. Use one image or video with empty text. Facebook Stories are public."
      ),
    snapchatLocale,
    pinterest,
    linkedin,
    tiktok,
    youtube,
    blueskyCard,
    blueskyReference,
    farcasterChannel,
    blueskyLanguages,
    threads,
    x: xOptions,
  };
  server.tool(
    "submit_post_for_review",
    "Create a post that requires separate approval. Schedule with Unix seconds or use publish_now for delivery upon approval. Retry only with identical inputs.",
    {
      ...createFields,
      idempotencyKey: createFields.idempotencyKey.unwrap(),
      socialProviderIds: z.array(z.string().min(1)).min(1),
      intent: z.enum(["schedule", "publish_now"]),
      scheduledAt: z.number().int().positive().optional(),
    },
    async (params, extra) => {
      if (
        (params.intent === "schedule") !==
        (params.scheduledAt !== undefined)
      ) {
        throw new Error(
          "Provide scheduledAt only for a scheduled review and always include it when scheduling."
        );
      }
      const created = await resolveClient(
        client,
        extra,
        "posts:write"
      ).createPost({
        ...params,
        status: params.intent === "schedule" ? "SCHEDULED" : "SAVED",
        submitForReview: true,
      });
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(created, null, 2) },
        ],
      };
    }
  );

  server.tool(
    "create_post",
    "Create a new post. Supply a unique idempotencyKey and reuse it only for identical retries.",
    {
      ...createFields,
      status: z
        .enum(["SAVED", "SCHEDULED"])
        .default("SAVED")
        .describe("Post status"),
    },
    async (params, extra) => {
      const resolved = resolveClient(client, extra, "posts:write");
      const created = await resolved.createPost({
        ...params,
        status: params.intent === "schedule" ? "SCHEDULED" : "SAVED",
        intent: params.intent,
      });
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(created, null, 2) },
        ],
      };
    }
  );

  server.tool(
    "update_post",
    "Edit the latest draft. Only explicit scheduling or moving to SAVED replaces a selected revision.",
    {
      id: z.string().describe("Post ID"),
      content: editedContent.optional(),
      status: z
        .enum(["SAVED", "SCHEDULED"])
        .optional()
        .describe("Updated status"),
      scheduledAt: z
        .number()
        .optional()
        .describe("Updated schedule time (Unix timestamp)"),
      workspaceId: z.string().optional().describe("Workspace ID"),
      snapchatLocale,
      pinterest,
      linkedin,
      tiktok,
      youtube,
      blueskyCard,
      blueskyReference,
      farcasterChannel,
      blueskyLanguages,
      threads,
      x: xOptions,
    },
    async (params, extra) => {
      const { id, ...data } = params;
      const result = await resolveClient(
        client,
        extra,
        "posts:write"
      ).updatePost(id, data);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    }
  );

  server.tool(
    "delete_post",
    "Delete a post (soft delete)",
    {
      id: z.string().describe("Post ID"),
      workspaceId: z.string().optional().describe("Workspace ID"),
    },
    async (params, extra) => {
      const result = await resolveClient(
        client,
        extra,
        "posts:write"
      ).deletePost(params.id, params.workspaceId);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    }
  );

  server.tool(
    "publish_post_now",
    "Publish a prepared post immediately; live workspace roles and reviews apply",
    {
      id: z.string().describe("Post ID"),
      workspaceId: z.string().optional().describe("Workspace ID"),
    },
    async (params, extra) => {
      const result = await resolveClient(
        client,
        extra,
        "posts:write"
      ).publishPostNow(params.id, params.workspaceId);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    }
  );
}
