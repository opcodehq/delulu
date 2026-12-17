import type { PostView, PostWrite } from "@delulu/contracts";
import type { LinkCard } from "@delulu/core/publishing/link-card";
import {
  type LinkedInAudience,
  type LinkedInMention,
  type LinkedInPoll,
  linkedInContentIssue,
} from "@delulu/core/publishing/linkedin";

import { pinterestSettingsSchema } from "@delulu/core/publishing/pinterest";
import { spotlightLocale } from "@delulu/core/publishing/snapchat";
import {
  youtubeCategoryIdPattern,
  youtubeRegionPattern,
} from "@delulu/core/publishing/youtube";
import {
  applyBlueskyOptions,
  applyTikTokOptions,
  applyTwitterPostOptions,
  type BlueskyCard,
  type BlueskyPostReference,
  linkedInVisibility,
  makePostGraphWrite,
  type SimplePostConnection,
  type SimplePostMedia,
  type SimplePostSegment,
  type TikTokPostOptions,
  type TwitterPostOptions,
  youtubeVisibility,
} from "./post-write.js";

import { applyThreadsOptions, type ThreadsPostOptions } from "./threads.js";

export {
  type LinkedInMention,
  type LinkedInPoll,
  linkedInAudiences,
  linkedInCardIssue,
  linkedInContentIssue,
  linkedInPollDurations,
  linkedInPollIssue,
  linkedInPollLimits,
} from "@delulu/core/publishing/linkedin";

export function applySnapchatLocale(
  connections: readonly SimplePostConnection[],
  locale: string
): SimplePostConnection[] {
  if (!spotlightLocale.test(locale)) {
    throw new Error("Use a Snapchat locale such as fr_CA");
  }
  if (!connections.some((c) => c.platform.toUpperCase() === "SNAPCHAT")) {
    throw new Error("Select a Snapchat account to set the Spotlight locale");
  }
  return connections.map((c) =>
    c.platform.toUpperCase() === "SNAPCHAT"
      ? { ...c, settings: { platform: "SNAPCHAT", values: { locale } } }
      : c
  );
}

export interface PinterestPostOptions {
  readonly boardId?: string;
  readonly boardSectionId?: string | null;
  readonly destinationLink?: string | null;
}

export function applyPinterestOptions(
  connections: readonly SimplePostConnection[],
  options?: PinterestPostOptions
): SimplePostConnection[] {
  if (!options) {
    return [...connections];
  }
  const pins = connections.filter(
    (c) => c.platform.toUpperCase() === "PINTEREST"
  );
  if (pins.length !== 1) {
    throw new Error(
      "Select exactly one Pinterest account for these board options"
    );
  }
  const pin = pins[0]!;
  const previous =
    pin.settings?.platform === "PINTEREST" ? pin.settings.values : {};
  const boardId = options.boardId ?? previous.boardId;
  const boardSectionId =
    options.boardSectionId === undefined && boardId === previous.boardId
      ? previous.boardSectionId
      : options.boardSectionId;
  const destinationLink =
    options.destinationLink === undefined
      ? previous.destinationLink
      : options.destinationLink;
  const parsed = pinterestSettingsSchema.safeParse({
    boardId,
    ...(boardSectionId ? { boardSectionId } : {}),
    ...(destinationLink ? { destinationLink } : {}),
  });
  if (
    !(boardId && parsed.success) ||
    options.boardSectionId === "" ||
    options.destinationLink === ""
  ) {
    throw new Error(
      "Use a numeric Pinterest board ID, optional numeric section ID and a valid destination link"
    );
  }
  return connections.map((item) =>
    item === pin
      ? { ...item, settings: { platform: "PINTEREST", values: parsed.data } }
      : item
  );
}

export interface YouTubePostOptions {
  readonly privacy?: "PUBLIC" | "PRIVATE" | "UNLISTED";
  readonly madeForKids?: boolean;
  readonly containsSyntheticMedia?: boolean;
  readonly hasPaidProductPlacement?: boolean | null;
  /** Null explicitly restores YouTube's default. */
  readonly category?: {
    readonly id: string;
    readonly regionCode: string;
  } | null;
}

export function applyYouTubeOptions(
  connections: readonly SimplePostConnection[],
  options?: YouTubePostOptions,
  privacy?: string
): SimplePostConnection[] {
  const selected = (connection: SimplePostConnection) =>
    connection.platform.toUpperCase() === "YOUTUBE";
  if (options && !connections.some(selected)) {
    throw new Error("YouTube options require a YouTube target");
  }
  const category = options?.category;
  if (
    category &&
    !(
      youtubeCategoryIdPattern.test(category.id) &&
      youtubeRegionPattern.test(category.regionCode)
    )
  ) {
    throw new Error("Use a YouTube category ID and a two-letter country code");
  }
  return connections.map((connection) => {
    if (!selected(connection) || (!options && privacy === undefined)) {
      return connection;
    }
    const saved =
      connection.settings?.platform === "YOUTUBE"
        ? connection.settings.values
        : undefined;
    if (
      options?.privacy &&
      privacy !== undefined &&
      privacy !== options.privacy
    ) {
      throw new Error("Conflicting YouTube visibility settings");
    }
    const visibility = youtubeVisibility(
      options?.privacy ?? privacy ?? saved?.privacy
    );
    const {
      category: previous,
      hasPaidProductPlacement: previousPlacement,
      ...rest
    } = saved ?? {};
    const placement =
      options?.hasPaidProductPlacement === undefined
        ? previousPlacement
        : options.hasPaidProductPlacement;
    const next = category === undefined ? previous : category;
    const values = {
      ...rest,
      privacy: visibility,
      madeForKids: options?.madeForKids ?? saved?.madeForKids ?? false,
      ...(options?.containsSyntheticMedia === undefined
        ? {}
        : { containsSyntheticMedia: options.containsSyntheticMedia }),
      ...(placement == null ? {} : { hasPaidProductPlacement: placement }),
      ...(next ? { category: next } : {}),
    } as const;
    return { ...connection, settings: { platform: "YOUTUBE", values } };
  });
}

type Draft = Pick<
  typeof PostView.Type,
  "draftTargets" | "targets" | "groups" | "draftVersion"
>;
type MediaEdit = SimplePostMedia & { readonly clearCover?: boolean };
export type PostSegmentEdit = Omit<SimplePostSegment, "media"> & {
  readonly media?: readonly MediaEdit[];
};
interface Edit extends PublishingOptions {
  connections: readonly SimplePostConnection[];
  content?: readonly PostSegmentEdit[];
  scheduledAt?: string | null;
}

export interface LinkedInPostOptions {
  readonly visibility?: LinkedInAudience;
  readonly disableResharing?: boolean;
  readonly card?: LinkCard | null;
  readonly poll?: LinkedInPoll | null;
  readonly reshareOf?: string | null;
  readonly mentions?: readonly LinkedInMention[] | null;
}

export function applyLinkedInOptions(
  connections: readonly SimplePostConnection[],
  options?: LinkedInPostOptions,
  privacy?: string
): SimplePostConnection[] {
  const selected = (c: SimplePostConnection) =>
    c.platform.toUpperCase() === "LINKEDIN";
  if (options && !connections.some(selected)) {
    throw new Error("Select a LinkedIn account for LinkedIn options");
  }
  return connections.map((connection) => {
    if (!selected(connection) || (!options && privacy === undefined)) {
      return connection;
    }
    const saved =
      connection.settings?.platform === "LINKEDIN"
        ? connection.settings.values
        : undefined;
    if (
      options?.visibility &&
      privacy !== undefined &&
      privacy !== options.visibility
    ) {
      throw new Error("Conflicting LinkedIn visibility settings");
    }
    const {
      card: previous,
      poll: previousPoll,
      reshareOf: previousSource,
      mentions: previousMentions,
      ...rest
    } = saved ?? {};
    const {
      card: supplied,
      poll: suppliedPoll,
      reshareOf: source,
      mentions: suppliedMentions,
      ...changes
    } = options ?? {};
    const card = supplied === undefined ? previous : supplied;
    const poll = suppliedPoll === undefined ? previousPoll : suppliedPoll;
    const reshareOf = source === undefined ? previousSource : source;
    const mentions =
      suppliedMentions === undefined ? previousMentions : suppliedMentions;
    const issue = linkedInContentIssue({
      mentions: mentions ?? undefined,
      poll: poll ?? undefined,
      card: card ?? undefined,
      reshareOf: reshareOf ?? undefined,
    });
    if (issue) {
      throw new Error(issue.message);
    }
    const visibility = linkedInVisibility(
      options?.visibility ?? privacy ?? saved?.visibility
    );
    return {
      ...connection,
      settings: {
        platform: "LINKEDIN",
        values: {
          ...rest,
          ...changes,
          visibility,
          ...(poll ? { poll } : {}),
          ...(reshareOf ? { reshareOf } : {}),
          ...(mentions ? { mentions } : {}),
          ...(card ? { card } : {}),
        },
      },
    };
  });
}

export function applyFarcasterChannel(
  connections: readonly SimplePostConnection[],
  channel: string | null | undefined
): SimplePostConnection[] {
  if (channel === undefined) {
    return [...connections];
  }
  const channelId = channel?.trim();
  if (channel !== null && !channelId) {
    throw new Error("Enter a Farcaster channel ID or explicitly clear it");
  }
  const selected = (item: SimplePostConnection) =>
    item.platform.toUpperCase() === "FARCASTER";
  if (!connections.some(selected)) {
    throw new Error("Choose a Farcaster account for the channel");
  }
  return connections.map((item) =>
    selected(item)
      ? {
          ...item,
          settings: {
            platform: "FARCASTER",
            values: channelId ? { channelId } : {},
          },
        }
      : item
  );
}

interface PublishingOptions {
  farcasterChannel?: string | null;
  tiktok?: TikTokPostOptions;
  linkedin?: LinkedInPostOptions;
  privacy?: string;
  snapchatLocale?: string;
  pinterest?: PinterestPostOptions;
  youtube?: YouTubePostOptions;
  blueskyCard?: BlueskyCard | null;
  blueskyReference?: BlueskyPostReference | null;
  blueskyLanguages?: readonly string[];
  threads?: ThreadsPostOptions;
  x?: TwitterPostOptions;
}

export function applyPublishingOptions(
  connections: readonly SimplePostConnection[],
  options: PublishingOptions
) {
  const cast =
    options.farcasterChannel === undefined
      ? connections
      : applyFarcasterChannel(connections, options.farcasterChannel);
  const pins = options.pinterest
    ? applyPinterestOptions(cast, options.pinterest)
    : cast;
  const localized =
    options.snapchatLocale === undefined
      ? pins
      : applySnapchatLocale(pins, options.snapchatLocale);
  const twitter = applyTwitterPostOptions(localized, options.x);
  const bluesky = applyBlueskyOptions(twitter, options);
  const linkedin = applyLinkedInOptions(
    bluesky,
    options.linkedin,
    options.privacy
  );
  const threads = applyThreadsOptions(linkedin, options.threads);
  const tiktok = applyTikTokOptions(threads, options.tiktok, options.privacy);
  return applyYouTubeOptions(tiktok, options.youtube, options.privacy);
}

/** Settings-only edits retain the original groups, per-target schedule and draft version. */
export function makePostEdit(
  current: Draft,
  edit: Edit
): typeof PostWrite.Type {
  const targets = current.draftTargets ?? current.targets;
  const saved = new Map(targets.map((target) => [target.connectionId, target]));
  const hasStory = targets.some(
    ({ settings }) =>
      (settings.platform === "FACEBOOK" || settings.platform === "INSTAGRAM") &&
      settings.values.shareToStory
  );
  if (
    hasStory &&
    (edit.privacy !== undefined ||
      edit.connections.some((c) => !saved.has(c.id)))
  ) {
    throw new Error(
      "Create a separate post to change the audience or add targets to a Story"
    );
  }
  const original = current.groups.find((group) => group.isDefault);
  if (!original) {
    throw new Error("The draft has no default content");
  }
  const content = edit.content;
  if (
    content &&
    (current.groups.length !== 1 || content.length !== original.segments.length)
  ) {
    throw new Error(
      "Edit custom groups or change the number of segments in the web editor"
    );
  }
  const segments =
    content?.map((segment, index) => {
      const previous = original.segments[index]!;
      return {
        ...previous,
        ...segment,
        media:
          segment.media?.map(({ clearCover, ...item }) => {
            const prior = previous.media.find((m) => m.id === item.id);
            const replacesCover =
              item.thumbnailMediaId !== undefined ||
              item.thumbnailTimestamp !== undefined;
            if (clearCover && replacesCover) {
              throw new Error(
                "Choose a new video cover or remove the saved cover"
              );
            }
            if (hasStory && replacesCover) {
              throw new Error("Stories cannot have a custom video cover");
            }
            if (clearCover || replacesCover) {
              return prior?.altText === undefined
                ? item
                : { altText: prior.altText, ...item };
            }
            return { ...prior, ...item };
          }) ?? previous.media,
      };
    }) ?? original.segments;
  const connections = edit.connections.map(
    ({ id, platform }): SimplePostConnection => {
      const settings = saved.get(id)?.settings;
      if (settings && settings.platform !== platform.toUpperCase()) {
        throw new Error("The selected account platform changed");
      }
      const privacy = edit.privacy;
      if (privacy !== undefined && settings) {
        if (settings.platform === "FACEBOOK" && privacy !== "PUBLIC") {
          throw new Error("Facebook Pages require public visibility");
        }
      }
      return { id, platform, settings };
    }
  );
  return makePostGraphWrite({
    connections: applyPublishingOptions(connections, edit),
    privacy: edit.privacy,
    source: "api",
    intent: edit.scheduledAt ? "schedule" : "draft",
    expectedDraftVersion: current.draftVersion,
    replaceSelectedRevision: edit.scheduledAt !== undefined,
    groups: current.groups.map((group) =>
      group.isDefault ? { ...group, segments } : group
    ),
    targetFor(id) {
      const prior = saved.get(id);
      return {
        groupId: prior?.groupId ?? original.id,
        scheduledAt:
          edit.scheduledAt === undefined
            ? (prior?.scheduledAt ?? null)
            : edit.scheduledAt,
      };
    },
  });
}
