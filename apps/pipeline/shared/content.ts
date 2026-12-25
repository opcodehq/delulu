import type { SupportedSocialPlatform } from "@delulu/design-system/lib/social-config";
import { z } from "zod";

export const webLink = /^https?:\/\//i;

export const stages = [
  "idea",
  "scripting",
  "created",
  "scheduled",
  "posted",
] as const;
export type Stage = (typeof stages)[number];

export const stageLabels: Record<Stage, string> = {
  idea: "Idea",
  scripting: "Scripting",
  created: "Created",
  scheduled: "Scheduled",
  posted: "Posted",
};

export const formats = [
  "reel",
  "video",
  "carousel",
  "image",
  "post",
  "thread",
  "story",
  "article",
] as const;
export type Format = (typeof formats)[number];

export const formatLabels: Record<Format, string> = {
  reel: "Reel",
  video: "Video",
  carousel: "Carousel",
  image: "Image",
  post: "Text post",
  thread: "Thread",
  story: "Story",
  article: "Article",
};

export const platforms = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "TWITTER",
  "LINKEDIN",
  "THREADS",
  "FACEBOOK",
  "PINTEREST",
  "BLUESKY",
  "FARCASTER",
  "SNAPCHAT",
  "GOOGLE_BUSINESS",
] as const satisfies readonly SupportedSocialPlatform[];
export type Platform = (typeof platforms)[number];

const stage = z.enum(stages);
const format = z.enum(formats);
const title = z.string().trim().min(1).max(300);
const longText = z.string().max(200_000);
const version = z.number().int().positive();

const link = z.object({
  url: z
    .string()
    .url()
    .max(2000)
    .refine((value) => webLink.test(value), "Use an http(s) link"),
  label: z.string().trim().max(120).optional(),
});
export type ContentLink = z.infer<typeof link>;

const unique = <T>(values: T[]) => [...new Set(values)];

const contentFields = {
  title,
  stage,
  format,
  platforms: z.array(z.enum(platforms)).max(12).transform(unique),
  tags: z
    .array(z.string().trim().toLowerCase().min(1).max(40))
    .max(20)
    .transform(unique),
  links: z.array(link).max(20),
  positioning: z.string().max(4000),
  script: longText,
  caption: z.string().max(65_000),
};

export const contentCreate = z
  .object({
    title,
    stage: stage.optional(),
    format: format.optional(),
    platforms: contentFields.platforms.optional(),
    tags: contentFields.tags.optional(),
    links: contentFields.links.optional(),
    positioning: contentFields.positioning.optional(),
    script: contentFields.script.optional(),
    caption: contentFields.caption.optional(),
    externalKey: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type ContentCreate = z.infer<typeof contentCreate>;

/** Fields two people can write at once. Changing one needs `expectedVersion`. */
export const writingFields = [
  "title",
  "positioning",
  "script",
  "caption",
] as const;
export type WritingField = (typeof writingFields)[number];

export const contentUpdateShape = {
  title: contentFields.title.optional(),
  stage: stage.optional(),
  format: format.optional(),
  platforms: contentFields.platforms.optional(),
  tags: contentFields.tags.optional(),
  links: contentFields.links.optional(),
  positioning: contentFields.positioning.optional(),
  script: contentFields.script.optional(),
  caption: contentFields.caption.optional(),
  archived: z.boolean().optional(),
  expectedVersion: version.optional(),
};
export const contentUpdate = z
  .object(contentUpdateShape)
  .strict()
  .refine(
    (value) =>
      value.expectedVersion !== undefined ||
      writingFields.every((field) => value[field] === undefined),
    "expectedVersion is required when changing the title, positioning, script or caption"
  );
export type ContentUpdate = z.infer<typeof contentUpdate>;

export const contentQueryShape = {
  stage: stage.optional(),
  format: format.optional(),
  platform: z.enum(platforms).optional(),
  tag: z.string().trim().toLowerCase().min(1).max(40).optional(),
  search: z.string().trim().max(200).optional(),
};
export const contentListQuery = z.object({
  ...contentQueryShape,
  archived: z.enum(["true", "false"]).optional(),
  createdSince: z.coerce.number().int().nonnegative().optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ContentListQuery = z.infer<typeof contentListQuery>;

export const boardQuery = z.object({
  format: contentQueryShape.format,
  platform: contentQueryShape.platform,
  tag: contentQueryShape.tag,
  search: contentQueryShape.search,
  // Day boundaries belong to the viewer's timezone, so the browser sends them.
  today: z.coerce.number().int().nonnegative(),
  week: z.coerce.number().int().nonnegative(),
});
export type BoardQuery = z.infer<typeof boardQuery>;

/** Who did something. Agents and Delulu have a name but no user ID. */
export interface Actor {
  readonly name: string;
  readonly userId: string | null;
}

export interface ContentSummary {
  readonly id: string;
  readonly title: string;
  readonly stage: Stage;
  readonly format: Format;
  readonly platforms: readonly Platform[];
  readonly tags: readonly string[];
  readonly positioning: string;
  readonly hasScript: boolean;
  readonly hasCaption: boolean;
  readonly createdBy: Actor;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly stageChangedAt: number;
  readonly archivedAt: number | null;
}

export interface Content extends ContentSummary {
  readonly links: readonly ContentLink[];
  readonly script: string;
  readonly caption: string;
  readonly version: number;
  readonly externalKey: string | null;
}

export interface Board {
  readonly columns: Record<
    Stage,
    { readonly total: number; readonly items: readonly ContentSummary[] }
  >;
  readonly createdToday: number;
  readonly createdThisWeek: number;
}

export interface ContentPage {
  readonly data: readonly ContentSummary[];
  readonly nextCursor: string | null;
}

export const docCreate = z
  .object({ title, body: longText.optional() })
  .strict();
export type DocCreate = z.infer<typeof docCreate>;

export const docUpdate = z
  .object({
    title: title.optional(),
    body: longText.optional(),
    archived: z.boolean().optional(),
    expectedVersion: version.optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.expectedVersion !== undefined ||
      (value.title === undefined && value.body === undefined),
    "expectedVersion is required when changing the title or body"
  );
export type DocUpdate = z.infer<typeof docUpdate>;

export interface DocSummary {
  readonly id: string;
  readonly title: string;
  readonly createdBy: Actor;
  readonly createdAt: number;
  readonly updatedAt: number;
}
export interface Doc extends DocSummary {
  readonly body: string;
  readonly version: number;
  readonly archivedAt: number | null;
}

export const activityActions = [
  "created",
  "edited",
  "moved",
  "archived",
  "restored",
  "sent",
] as const;
export interface Activity {
  readonly id: number;
  readonly at: number;
  readonly actor: Actor;
  readonly action: (typeof activityActions)[number];
  readonly subjectType: "content" | "doc";
  readonly subjectId: string;
  readonly subjectTitle: string;
  readonly detail: string;
}
export interface ActivityPage {
  readonly data: readonly Activity[];
  readonly nextCursor: number | null;
}

export interface AgentToken {
  readonly id: string;
  readonly name: string;
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
}

export const tokenCreate = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .refine(
      (value) => value.toLowerCase() !== "delulu",
      "Delulu uses that name itself. Choose another."
    ),
});
