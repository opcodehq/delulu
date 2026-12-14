import {
  type TikTokSettings,
  tikTokSettingsSchema,
} from "@delulu/core/publishing/post";

export {
  promotionContentValues,
  tikTokPrivacyValues,
} from "@delulu/core/publishing/post";

import { PostWrite } from "@delulu/contracts";
import { MediaId, makeId, PostGroupId } from "@delulu/core";
import {
  type BlueskyCard,
  blueskyCardIssue,
  blueskyLanguageIssue,
  parseBlueskyPost,
} from "@delulu/core/publishing/bluesky";
import { facebookPageAudienceIssue } from "@delulu/core/publishing/facebook";
import {
  isLinkedInAudience,
  linkedInMentionIssue,
} from "@delulu/core/publishing/linkedin";
import {
  parseTwitterPostId,
  twitterPollIssue,
  twitterReplyIssue,
} from "@delulu/core/publishing/twitter";
import { Schema } from "effect";
import type { ApiClient } from "./client.js";
import type { EffectRunner } from "./effect.js";
import { checkThreadsPreview } from "./threads.js";

export interface SimplePostConnection {
  readonly id: string;
  readonly platform: string;
  readonly settings?: (typeof PostWrite.Type)["targets"][number]["settings"];
}

type TargetSettings = (typeof PostWrite.Type)["targets"][number]["settings"];
type TwitterTargetValues = Extract<
  TargetSettings,
  { readonly platform: "TWITTER" }
>["values"];

/** X publishing options shared by the CLI and MCP tools. */
export interface TwitterPostOptions {
  readonly poll?: NonNullable<TwitterTargetValues["poll"]> | null;
  readonly replyRestriction?: TwitterTargetValues["replyRestriction"];
  /** X post URL or numeric ID to quote from the first post. */
  readonly quotePost?: string;
  /** Parent of the first X post. Null clears a saved parent. */
  readonly replyToPost?: string | null;
  /** Publishes a native X Article with this title instead of a post. */
  readonly articleTitle?: string;
}

export const hasTwitterPostOptions = (
  options: TwitterPostOptions | undefined
): options is TwitterPostOptions =>
  options !== undefined &&
  Object.values(options).some((value) => value !== undefined);

const isTwitter = (connection: { readonly platform: string }) =>
  connection.platform.toUpperCase() === "TWITTER";

/**
 * Merges X options onto the X targets, keeping any settings they already
 * have. Throws when the options cannot apply to the selected targets.
 */
export const applyTwitterPostOptions = <
  Connection extends SimplePostConnection,
>(
  connections: readonly Connection[],
  options: TwitterPostOptions | undefined
): Connection[] => {
  if (!hasTwitterPostOptions(options)) {
    return [...connections];
  }
  if (!connections.some(isTwitter)) {
    throw new Error("X options need at least one X account target");
  }
  const quote = options.quotePost?.trim();
  if (quote && !parseTwitterPostId(quote)) {
    throw new Error(
      "The quoted post must be an X post ID or https://x.com/.../status/... URL"
    );
  }
  if (options.articleTitle !== undefined && !options.articleTitle.trim()) {
    throw new Error("X Article titles cannot be empty");
  }
  return connections.map((connection) => {
    if (!isTwitter(connection)) {
      return connection;
    }
    const current: TwitterTargetValues =
      connection.settings?.platform === "TWITTER"
        ? connection.settings.values
        : { replyRestriction: "everyone" };
    // Switching to an Article drops post-only settings, as the composer does.
    const base: TwitterTargetValues =
      options.articleTitle === undefined
        ? current
        : {
            ...current,
            replyToTweetId: undefined,
            quoteTweetId: "",
            replyRestriction: "everyone",
          };
    const values: TwitterTargetValues = {
      ...base,
      ...(options.poll === undefined
        ? {}
        : { poll: options.poll ?? undefined }),
      ...(options.replyRestriction === undefined
        ? {}
        : { replyRestriction: options.replyRestriction }),
      ...(options.replyToPost === undefined
        ? {}
        : { replyToTweetId: options.replyToPost?.trim() }),
      ...(options.quotePost === undefined ? {} : { quoteTweetId: quote }),
      ...(options.articleTitle === undefined
        ? {}
        : { format: "article", articleTitle: options.articleTitle.trim() }),
    };
    const replyIssue = twitterReplyIssue(values);
    if (replyIssue) {
      throw new Error(replyIssue);
    }
    const pollIssue = twitterPollIssue(values, false);
    if (pollIssue) {
      throw new Error(pollIssue);
    }
    if (values.format === "article" && values.quoteTweetId) {
      throw new Error("X Articles cannot quote a post");
    }
    if (values.format === "article" && values.replyRestriction !== "everyone") {
      throw new Error("Reply restrictions are only available for X posts");
    }
    return { ...connection, settings: { platform: "TWITTER", values } };
  });
};

export interface SimplePostMedia {
  readonly id: string;
  readonly altText?: string;
  readonly thumbnailMediaId?: string;
  readonly thumbnailTimestamp?: number;
}

export interface SimplePostSegment {
  readonly text: string;
  readonly title?: string;
  readonly tags?: readonly string[];
  readonly media?: readonly SimplePostMedia[];
  readonly delayMinutes?: number;
}

export interface ComposerPostConnection extends SimplePostConnection {
  /** Ordered content used only by this connection. Omit to use the default. */
  readonly segments?: readonly SimplePostSegment[];
}

export interface ComposerPostInput {
  readonly segments: readonly SimplePostSegment[];
  readonly connections: readonly ComposerPostConnection[];
  readonly intent?: "draft" | "schedule" | "publish_now";
  readonly idempotencyKey?: string;
  readonly defaultGroupId?: string;
  readonly scheduledAt?: string | null;
  readonly source?: "app" | "api" | "automation";
  readonly privacy?: string;
}

export interface SimplePostInput {
  readonly caption: string;
  readonly connections: readonly SimplePostConnection[];
  readonly intent?: "draft" | "schedule" | "publish_now";
  readonly idempotencyKey?: string;
  readonly defaultGroupId?: string;
  readonly mediaIds?: readonly string[];
  readonly media?: readonly SimplePostMedia[];
  readonly scheduledAt?: string | null;
  readonly privacy?: string;
}

export function storySettings(platform: string): TargetSettings {
  switch (platform.toUpperCase()) {
    case "FACEBOOK":
      return {
        platform: "FACEBOOK",
        values: { privacy: "PUBLIC", shareToStory: true },
      };
    case "INSTAGRAM":
      return {
        platform: "INSTAGRAM",
        values: {
          shareToFeed: false,
          shareToStory: true,
          trialReels: false,
          graduationStrategy: "MANUAL",
        },
      };
    default:
      throw new Error("Stories require Instagram or Facebook Page targets");
  }
}

export function linkedInVisibility(value = "PUBLIC") {
  if (!isLinkedInAudience(value)) {
    throw new Error("Invalid LinkedIn visibility");
  }
  return value;
}

export function youtubeVisibility(value = "PUBLIC") {
  if (value !== "PRIVATE" && value !== "UNLISTED" && value !== "PUBLIC") {
    throw new Error("YouTube privacy must be PRIVATE, UNLISTED or PUBLIC");
  }
  return value;
}

export type TikTokPostOptions = Partial<TikTokSettings>;

function tikTokSettings(
  input: Omit<TikTokPostOptions, "privacy"> & { privacy?: string }
) {
  const parsed = tikTokSettingsSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      issue?.path[0] === "privacy"
        ? "Choose a valid TikTok privacy level for this creator"
        : (issue?.message ?? "Invalid TikTok settings")
    );
  }
  return { platform: "TIKTOK", values: parsed.data } as const;
}

export function applyTikTokOptions(
  connections: readonly SimplePostConnection[],
  options?: TikTokPostOptions,
  privacy?: string
): SimplePostConnection[] {
  const selected = (c: SimplePostConnection) =>
    c.platform.toUpperCase() === "TIKTOK";
  if (options && !connections.some(selected)) {
    throw new Error("TikTok settings require a TikTok account");
  }
  return connections.map((connection) => {
    if (!selected(connection)) {
      return connection;
    }
    const saved =
      connection.settings?.platform === "TIKTOK"
        ? connection.settings.values
        : undefined;
    if (
      options?.privacy &&
      privacy !== undefined &&
      privacy !== options.privacy
    ) {
      throw new Error("Conflicting TikTok privacy choices");
    }
    const settings = tikTokSettings({
      ...saved,
      ...options,
      privacy: options?.privacy ?? privacy ?? saved?.privacy,
    });
    return { ...connection, settings };
  });
}

const settingsFor = (
  platform: string,
  input: Pick<ComposerPostInput, "intent" | "scheduledAt" | "privacy">
) => {
  const { privacy } = input;
  switch (platform.toUpperCase()) {
    case "SNAPCHAT":
      return { platform: "SNAPCHAT", values: { locale: "en_US" } } as const;
    case "BLUESKY":
      return { platform: "BLUESKY", values: {} } as const;
    case "FACEBOOK": {
      const issue = facebookPageAudienceIssue(privacy ?? "PUBLIC", input);
      if (issue) {
        throw new Error(issue);
      }
      return {
        platform: "FACEBOOK",
        values: { privacy: privacy ?? "PUBLIC" },
      } as const;
    }
    case "FARCASTER":
      return { platform: "FARCASTER", values: {} } as const;
    case "GOOGLE_BUSINESS":
      return {
        platform: "GOOGLE_BUSINESS",
        values: { topicType: "STANDARD" },
      } as const;
    case "INSTAGRAM":
      return {
        platform: "INSTAGRAM",
        values: {
          shareToFeed: true,
          shareToStory: false,
          trialReels: false,
          graduationStrategy: "MANUAL",
        },
      } as const;
    case "LINKEDIN":
      return {
        platform: "LINKEDIN",
        values: { visibility: linkedInVisibility(privacy) },
      } as const;
    case "PINTEREST":
      return { platform: "PINTEREST", values: {} } as const;
    case "THREADS":
      return {
        platform: "THREADS",
        values: { replyControl: "everyone" },
      } as const;
    case "TIKTOK":
      return tikTokSettings({ privacy });
    case "TWITTER":
      return {
        platform: "TWITTER",
        values: { replyRestriction: "everyone" },
      } as const;
    case "YOUTUBE":
      return {
        platform: "YOUTUBE",
        values: {
          privacy: youtubeVisibility(privacy),
          madeForKids: false,
        },
      } as const;
    default:
      throw new Error(`Unsupported connection platform: ${platform}`);
  }
};

const validateMedia = (segments: readonly SimplePostSegment[]) => {
  const media = segments.flatMap((segment) => segment.media ?? []);
  if (
    media.some(
      (item) =>
        !Schema.is(MediaId)(item.id) ||
        (item.thumbnailMediaId !== undefined &&
          !Schema.is(MediaId)(item.thumbnailMediaId))
    )
  ) {
    throw new Error(
      "Selected media is not ready. Remove it and add it to the post again."
    );
  }
};

// The server fingerprints the entire post. Keep the group ID stable across
// retries, even when a different process handles the second request.
export async function submissionGroupId(workspaceId: string, key: string) {
  const input = new TextEncoder().encode(JSON.stringify([workspaceId, key]));
  const digest = await crypto.subtle.digest("SHA-256", input);
  const bytes = new Uint8Array(digest, 0, 9);
  return (
    "post_group_" +
    btoa(String.fromCharCode(...bytes))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
  );
}

const makeGroup = (
  segments: readonly SimplePostSegment[],
  isDefault: boolean,
  id: string = makeId(PostGroupId)
) => ({
  id,
  isDefault,
  segments: segments.map((segment) => ({
    text: segment.text,
    title: segment.title,
    tags: segment.tags,
    media: segment.media ?? [],
    ...(segment.delayMinutes === undefined
      ? {}
      : { delayMinutes: segment.delayMinutes }),
  })),
});

/** Builds a post graph with ordered segments and optional per-target content. */
export const makeComposerPostWrite = (
  input: ComposerPostInput
): typeof PostWrite.Type => {
  const defaultGroup = makeGroup(input.segments, true, input.defaultGroupId);
  const customGroups = new Map(
    input.connections.flatMap((connection) =>
      connection.segments === undefined
        ? []
        : [[connection.id, makeGroup(connection.segments, false)] as const]
    )
  );

  return makePostGraphWrite({
    ...input,
    groups: [defaultGroup, ...customGroups.values()],
    targetFor: (id) => ({
      groupId: customGroups.get(id)?.id ?? defaultGroup.id,
      scheduledAt: input.scheduledAt ?? null,
    }),
  });
};

interface PostGraphWrite extends Omit<ComposerPostInput, "segments"> {
  readonly groups: (typeof PostWrite.Type)["groups"];
  readonly expectedDraftVersion?: number;
  readonly replaceSelectedRevision?: boolean;
  readonly targetFor: (id: string) => {
    groupId: string;
    scheduledAt: string | null;
  };
}

export function makePostGraphWrite(
  input: PostGraphWrite
): typeof PostWrite.Type {
  validateMedia(input.groups.flatMap((group) => group.segments));
  const targets = input.connections.map((connection) => {
    const target = input.targetFor(connection.id);
    if (
      input.source === "api" &&
      connection.settings?.platform === "TWITTER" &&
      connection.settings.values.poll
    ) {
      const first = input.groups.find((group) => group.id === target.groupId)
        ?.segments[0];
      const issue = twitterPollIssue(
        connection.settings.values,
        Boolean(first?.media.length)
      );
      if (issue) {
        throw new Error(issue);
      }
    }
    if (
      input.source === "api" &&
      connection.settings?.platform === "LINKEDIN" &&
      connection.settings.values.mentions
    ) {
      const segment = input.groups.find((group) => group.id === target.groupId)
        ?.segments[0];
      const issue = linkedInMentionIssue(
        connection.settings.values.mentions,
        segment?.text ?? ""
      );
      if (issue) {
        throw new Error(issue);
      }
    }
    if (input.source === "api" && connection.settings?.platform === "THREADS") {
      const first = input.groups.find((group) => group.id === target.groupId)
        ?.segments[0];
      checkThreadsPreview(connection, Boolean(first?.media.length));
    }
    return {
      connectionId: connection.id,
      ...target,
      settings: connection.settings ?? settingsFor(connection.platform, input),
    };
  });
  return Schema.decodeUnknownSync(PostWrite)({
    groups: input.groups,
    targets,
    intent: input.intent,
    ...(input.expectedDraftVersion === undefined
      ? {}
      : { expectedDraftVersion: input.expectedDraftVersion }),
    ...(input.replaceSelectedRevision === undefined
      ? {}
      : { replaceSelectedRevision: input.replaceSelectedRevision }),
    ...(input.idempotencyKey === undefined
      ? {}
      : { externalSubmissionId: input.idempotencyKey }),
    source: input.source ?? "app",
  });
}

export const makeSimplePostWrite = (
  input: SimplePostInput
): typeof PostWrite.Type => {
  const media: readonly SimplePostMedia[] =
    input.media ?? (input.mediaIds ?? []).map((id) => ({ id }));
  return makeComposerPostWrite({
    segments: [{ text: input.caption, media }],
    defaultGroupId: input.defaultGroupId,
    connections: input.connections,
    intent: input.intent,
    idempotencyKey: input.idempotencyKey,
    scheduledAt: input.scheduledAt,
    source: "api",
    privacy: input.privacy,
  });
};

export type BlueskyPostReference = NonNullable<
  Extract<TargetSettings, { platform: "BLUESKY" }>["values"]["reference"]
>;
export interface BlueskyLink {
  readonly kind: "reply" | "quote";
  readonly link: string;
}

export async function pinBlueskyPost(
  client: ApiClient,
  run: EffectRunner["run"],
  workspaceId: string,
  connections: readonly { id: string; platform: string }[],
  input?: BlueskyLink | null
): Promise<BlueskyPostReference | null | undefined> {
  if (input === undefined) {
    return;
  }
  const account = connections.find(
    (c) => c.platform.toUpperCase() === "BLUESKY"
  );
  if (!account) {
    throw new Error("A Bluesky reference requires a Bluesky target");
  }
  if (input === null) {
    return null;
  }
  const link = input.link.trim().split("?")[0] ?? "";
  if (!parseBlueskyPost(link)) {
    throw new Error("Enter a Bluesky post link or AT URI");
  }
  const { post, root } = await run(
    client.connections.blueskyPost({
      params: { workspaceId, id: account.id },
      query: { link },
    })
  );
  return { kind: input.kind, post, root };
}

export {
  type BlueskyCard,
  blueskyCardIssue,
} from "@delulu/core/publishing/bluesky";

export function applyBlueskyOptions(
  connections: readonly SimplePostConnection[],
  {
    blueskyLanguages: languages,
    blueskyReference: reference,
    blueskyCard: card,
  }: {
    blueskyLanguages?: readonly string[];
    blueskyReference?: BlueskyPostReference | null;
    blueskyCard?: BlueskyCard | null;
  }
): SimplePostConnection[] {
  if (
    languages === undefined &&
    reference === undefined &&
    card === undefined
  ) {
    return [...connections];
  }
  const issue =
    blueskyLanguageIssue(languages) ?? blueskyCardIssue(card ?? undefined);
  if (issue) {
    throw new Error(issue);
  }
  const selected = (item: SimplePostConnection) =>
    item.platform.toUpperCase() === "BLUESKY";
  if (!connections.some(selected)) {
    if (card) {
      throw new Error("Link cards require a Bluesky account");
    }
    throw new Error("Post languages require at least one Bluesky account");
  }
  return connections.map((item) => {
    if (!selected(item)) {
      return item;
    }
    const saved =
      item.settings?.platform === "BLUESKY" ? item.settings.values : {};
    const { reference: previous, card: previousCard, ...rest } = saved;
    const nextCard = card === undefined ? previousCard : card;
    const next = reference === undefined ? previous : reference;
    return {
      ...item,
      settings: {
        platform: "BLUESKY",
        values: {
          ...rest,
          ...(languages ? { languages } : {}),
          ...(nextCard ? { card: nextCard } : {}),
          ...(next ? { reference: next } : {}),
        },
      },
    };
  });
}
