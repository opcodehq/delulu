import type { PostView, PostWrite } from "@delulu/contracts";
import {
  youtubeCategoryIdPattern,
  youtubeRegionPattern,
} from "@delulu/core/publishing/youtube";
import {
  applyBlueskyOptions,
  applyTwitterPostOptions,
  type BlueskyPostReference,
  makePostGraphWrite,
  type SimplePostConnection,
  type SimplePostSegment,
  type TwitterPostOptions,
  youtubeVisibility,
} from "./post-write.js";

export interface YouTubePostOptions {
  readonly privacy?: "PUBLIC" | "PRIVATE" | "UNLISTED";
  readonly madeForKids?: boolean;
  readonly containsSyntheticMedia?: boolean;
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
    const { category: previous, ...rest } = saved ?? {};
    const next = category === undefined ? previous : category;
    const values = {
      ...rest,
      privacy: visibility,
      madeForKids: options?.madeForKids ?? saved?.madeForKids ?? false,
      ...(options?.containsSyntheticMedia === undefined
        ? {}
        : { containsSyntheticMedia: options.containsSyntheticMedia }),
      ...(next ? { category: next } : {}),
    } as const;
    return { ...connection, settings: { platform: "YOUTUBE", values } };
  });
}

type Draft = Pick<
  typeof PostView.Type,
  "draftTargets" | "targets" | "groups" | "draftVersion"
>;
interface Edit {
  connections: readonly SimplePostConnection[];
  content?: readonly SimplePostSegment[];
  scheduledAt?: string | null;
  privacy?: string;
  youtube?: YouTubePostOptions;
  blueskyReference?: BlueskyPostReference | null;
  blueskyLanguages?: readonly string[];
  x?: TwitterPostOptions;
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
          segment.media?.map((item) => ({
            ...previous.media.find((m) => m.id === item.id),
            ...item,
          })) ?? previous.media,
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
        if (settings.platform === "LINKEDIN") {
          if (privacy !== "PUBLIC" && privacy !== "CONNECTIONS") {
            throw new Error("Invalid LinkedIn visibility");
          }
          return {
            id,
            platform,
            settings: {
              ...settings,
              values: { ...settings.values, visibility: privacy },
            },
          };
        }
        if (settings.platform === "TIKTOK") {
          if (
            privacy !== "PUBLIC_TO_EVERYONE" &&
            privacy !== "MUTUAL_FOLLOW_FRIENDS" &&
            privacy !== "FOLLOWER_OF_CREATOR" &&
            privacy !== "SELF_ONLY"
          ) {
            throw new Error("Invalid TikTok privacy");
          }
          return {
            id,
            platform,
            settings: { ...settings, values: { ...settings.values, privacy } },
          };
        }
        if (settings.platform === "FACEBOOK" && privacy !== "PUBLIC") {
          throw new Error("Facebook Pages require public visibility");
        }
      }
      return { id, platform, settings };
    }
  );
  const configured = applyYouTubeOptions(
    applyBlueskyOptions(
      applyTwitterPostOptions(connections, edit.x),
      edit.blueskyLanguages,
      edit.blueskyReference
    ),
    edit.youtube,
    edit.privacy
  );
  return makePostGraphWrite({
    connections: configured,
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
