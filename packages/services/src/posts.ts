import { connectionRegistry } from "@delulu/connections";
import { threadIssue } from "@delulu/connections/catalog";
import {
  ConflictError,
  type MediaRefInput,
  NotFoundError,
  PostGroupInput,
  PostTargetInput,
  type PostView,
  type PostWrite,
  ValidationError,
} from "@delulu/contracts";
import {
  contentFingerprint,
  makeId,
  PlatformSettings,
  PostId,
  type PostRevisionId,
  PostTargetId,
  rolePermissions,
  validateContentGraph,
  type WorkspaceId,
  type WorkspaceRole,
} from "@delulu/core";
import {
  blueskyCardIssue,
  blueskySequenceIssue,
} from "@delulu/core/publishing/bluesky";
import {
  type FacebookStoryMedia,
  facebookFeedMediaIssue,
  facebookLinkIssue,
  facebookPageAudienceIssue,
  facebookStoryIssue,
  facebookStoryMediaIssue,
} from "@delulu/core/publishing/facebook";
import { castIssue } from "@delulu/core/publishing/farcaster";
import {
  GoogleBusinessTargetValues,
  googleBusinessSubmissionIssues,
} from "@delulu/core/publishing/google-business";
import {
  instagramContentIssue,
  instagramPostIssues,
} from "@delulu/core/publishing/instagram";
import {
  isLinkedInPage,
  linkedInAudienceIssue,
  linkedInCommentaryIssue,
  linkedInContentIssue,
  linkedInMediaIssue,
} from "@delulu/core/publishing/linkedin";
import { pinterestContentIssue } from "@delulu/core/publishing/pin-content";
import { PinterestTargetValues } from "@delulu/core/publishing/pinterest";
import {
  spotlightDurationValid,
  spotlightFileValid,
  spotlightLength,
  spotlightLimits,
} from "@delulu/core/publishing/snapchat";
import {
  threadsPreviewIssue,
  threadsSequenceIssue,
} from "@delulu/core/publishing/threads";
import { tikTokSubmissionIssue } from "@delulu/core/publishing/tiktok";
import {
  twitterMediaErrors,
  validateTwitterContent,
} from "@delulu/core/publishing/twitter";
import {
  hasVideoCover,
  videoCoverIssue,
} from "@delulu/core/publishing/video-cover";
import { youtubeContentIssue } from "@delulu/core/publishing/youtube";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { JobService } from "./jobs";
import { appendPostRevision, assertReplaceablePlan } from "./post-revisions";
import { type ProductQuotaError, QuotaGuard } from "./quota";
import { requestFingerprint } from "./request-fingerprint";

type PostWriteInput = typeof PostWrite.Type;
type PostOutput = typeof PostView.Type;

// API rows created before client-side ID generation was corrected can contain
// non-canonical group or media IDs. They are still valid PostView strings and
// must remain readable so a user can open and replace those drafts.
export const decodePostContentForView = Schema.decodeUnknownSync(
  Schema.Struct({ groups: Schema.Array(PostGroupInput) })
);

const decodePlatformSettings = Schema.decodeUnknownSync(PlatformSettings);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Per-field validity so one bad stored value cannot hide the whole post. */
const fieldValidators = (
  fields: Readonly<Record<string, Schema.Top>>
): Readonly<Record<string, (values: Record<string, unknown>) => boolean>> =>
  Object.fromEntries(
    Object.entries(fields).map(([key, field]) => {
      const is = Schema.is(Schema.Struct({ [key]: field }) as never);
      return [
        key,
        (values: Record<string, unknown>) => is({ [key]: values[key] }),
      ];
    })
  );

/**
 * Platforms whose stored values are dropped field-by-field when invalid so the
 * user re-enters them; write and publish validation stay strict. Older
 * Pinterest targets stored free-text board names.
 */
const viewableFieldRules: Partial<
  Record<
    string,
    {
      readonly isValid: ReturnType<typeof fieldValidators>;
      readonly dependsOn?: Readonly<Record<string, string>>;
    }
  >
> = {
  PINTEREST: {
    isValid: fieldValidators(PinterestTargetValues.fields),
    // A section belongs to the board being replaced.
    dependsOn: { boardSectionId: "boardId" },
  },
  GOOGLE_BUSINESS: {
    isValid: fieldValidators(GoogleBusinessTargetValues.fields),
  },
};

const viewableValues = (
  platform: string,
  values: Record<string, unknown>
): Record<string, unknown> => {
  const rules = viewableFieldRules[platform];
  if (!rules) {
    return values;
  }
  const isValid = (key: string) => rules.isValid[key]?.(values) === true;
  return Object.fromEntries(
    Object.entries(values).filter(([key]) => {
      const parent = rules.dependsOn?.[key];
      return isValid(key) && (parent === undefined || isValid(parent));
    })
  );
};

export const decodePostTargetSettingsForView = (
  value: unknown
): typeof PlatformSettings.Type => {
  try {
    return decodePlatformSettings(value);
  } catch (error) {
    if (!(isRecord(value) && typeof value.platform === "string")) {
      throw error;
    }
    const definition =
      connectionRegistry[value.platform as keyof typeof connectionRegistry];
    if (!(definition && isRecord(definition.settings.defaults))) {
      throw error;
    }
    const values = isRecord(value.values) ? value.values : {};
    return decodePlatformSettings({
      ...value,
      values: {
        ...definition.settings.defaults,
        ...viewableValues(value.platform, values),
      },
    });
  }
};
const decodeStoredTargetPlan = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      ...PostTargetInput.fields,
      settings: Schema.Unknown,
    })
  )
);

/** Backfilled plans can contain the same incomplete settings as legacy targets. */
export const decodePostTargetPlanForView = (
  value: unknown
): readonly (typeof PostTargetInput.Type)[] =>
  decodeStoredTargetPlan(value).map((target) => ({
    ...target,
    settings: decodePostTargetSettingsForView(target.settings),
  }));

export const postRequiresTarget = (intent: PostWriteInput["intent"]): boolean =>
  intent !== "draft";

export interface PostActor {
  readonly memberId: string;
  readonly role: WorkspaceRole;
}

const PostRow = Schema.Struct({
  id: Schema.String,
  workspaceId: Schema.String,
  status: Schema.String,
  content: Schema.Unknown,
  selectedContent: Schema.Unknown,
  draftTargets: Schema.Unknown,
  draftVersion: Schema.Number,
  draftRevisionId: Schema.NullOr(Schema.String),
  selectedRevisionId: Schema.NullOr(Schema.String),
  source: Schema.String,
  externalSubmissionId: Schema.NullOr(Schema.String),
  createdAt: Schema.DateTimeUtcFromDate,
  updatedAt: Schema.DateTimeUtcFromDate,
});
const TargetRow = Schema.Struct({
  revisionId: Schema.NullOr(Schema.String),
  id: Schema.String,
  postId: Schema.String,
  connectionId: Schema.String,
  groupId: Schema.String,
  settings: Schema.Unknown,
  scheduledAt: Schema.NullOr(Schema.DateTimeUtcFromDate),
  status: Schema.String,
  platformPostId: Schema.NullOr(Schema.String),
  platformPostUrl: Schema.NullOr(Schema.String),
  postedAt: Schema.NullOr(Schema.DateTimeUtcFromDate),
  error: Schema.NullOr(Schema.String),
  attempts: Schema.Number,
});
const ConnectionPlatform = Schema.Struct({
  profileId: Schema.String,
  accountType: Schema.NullOr(Schema.String),
  id: Schema.String,
  platform: Schema.String,
});

const iso = (value: DateTime.Utc | null): string | null =>
  value === null ? null : DateTime.formatIso(value);

/**
 * Normalizes the optional `status` filter into a status list. Accepts a single
 * value ("failed") or a comma-separated set ("failed,partially_failed") so a
 * caller like the dashboard's failed-posts card can count every post that needs
 * attention. Returns null when no usable filter was supplied, meaning "no
 * status constraint" — critically, both the row query and the total count read
 * from this same parse so the headline number can never drift from the rows.
 */
const parseStatuses = (status: string | undefined): string[] | null => {
  if (!status) {
    return null;
  }
  const list = status
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return list.length > 0 ? list : null;
};

/** Post graph commands and hydrated reads. All cross-row changes are atomic. */
export class PostService extends Context.Service<
  PostService,
  {
    readonly list: (input: {
      readonly workspaceId: WorkspaceId;
      readonly limit: number;
      readonly offset: number;
      readonly status?: string;
    }) => Effect.Effect<{
      readonly data: readonly PostOutput[];
      readonly total: number;
      readonly limit: number;
      readonly offset: number;
    }>;
    readonly get: (
      workspaceId: WorkspaceId,
      id: string
    ) => Effect.Effect<PostOutput, NotFoundError>;
    readonly create: (input: {
      readonly workspaceId: WorkspaceId;
      readonly actor: PostActor;
      readonly value: PostWriteInput;
    }) => Effect.Effect<
      PostOutput,
      ValidationError | NotFoundError | ConflictError | ProductQuotaError
    >;
    readonly update: (input: {
      readonly workspaceId: WorkspaceId;
      readonly postId: string;
      readonly actor: PostActor;
      readonly value: PostWriteInput;
    }) => Effect.Effect<
      PostOutput,
      ValidationError | NotFoundError | ConflictError | ProductQuotaError
    >;
    readonly remove: (
      workspaceId: WorkspaceId,
      id: string
    ) => Effect.Effect<void, NotFoundError>;
    readonly publishNow: (input: {
      readonly workspaceId: WorkspaceId;
      readonly postId: string;
      readonly actor: PostActor;
    }) => Effect.Effect<PostOutput, ConflictError | NotFoundError>;
    readonly retryTarget: (input: {
      readonly workspaceId: WorkspaceId;
      readonly postId: string;
      readonly targetId: string;
    }) => Effect.Effect<
      PostOutput["targets"][number],
      NotFoundError | ConflictError
    >;
    readonly validateSelected: (
      workspaceId: WorkspaceId,
      postId: string,
      intent: "schedule" | "publish_now"
    ) => Effect.Effect<void, ConflictError | NotFoundError>;
    readonly updateTarget: (input: {
      readonly workspaceId: WorkspaceId;
      readonly postId: string;
      readonly targetId: string;
      readonly groupId?: string;
      readonly settings?: typeof PlatformSettings.Type;
      readonly scheduledAt?: string | null;
      readonly actor: PostActor;
    }) => Effect.Effect<
      PostOutput["targets"][number],
      NotFoundError | ValidationError | ConflictError | ProductQuotaError
    >;
  }
>()("@delulu/services/PostService") {
  static readonly layer = Layer.effect(
    PostService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const jobs = yield* JobService;
      const quota = yield* QuotaGuard;
      const hydrate = (
        posts: readonly (typeof PostRow.Type)[],
        targets: readonly (typeof TargetRow.Type)[]
      ): readonly PostOutput[] => {
        const byPost = new Map<string, (typeof TargetRow.Type)[]>();
        for (const target of targets) {
          const entries = byPost.get(target.postId) ?? [];
          entries.push(target);
          byPost.set(target.postId, entries);
        }
        return posts.map((post) => {
          const content = decodePostContentForView(post.content);
          return {
            id: post.id,
            workspaceId: post.workspaceId,
            status: post.status as PostOutput["status"],
            groups: content.groups,
            draftVersion: post.draftVersion,
            draftRevisionId: post.draftRevisionId,
            selectedRevisionId: post.selectedRevisionId,
            hasUnselectedChanges:
              post.draftRevisionId !== post.selectedRevisionId,
            selectedGroups: post.selectedContent
              ? decodePostContentForView(post.selectedContent).groups
              : content.groups,
            ...(post.draftTargets === null
              ? {}
              : {
                  draftTargets: decodePostTargetPlanForView(post.draftTargets),
                }),
            targets: (byPost.get(post.id) ?? []).map((target) => ({
              id: target.id,
              revisionId: target.revisionId,
              connectionId: target.connectionId,
              groupId: target.groupId,
              settings: decodePostTargetSettingsForView(target.settings),
              scheduledAt: iso(target.scheduledAt),
              status: target.status as PostOutput["targets"][number]["status"],
              platformPostId: target.platformPostId,
              platformPostUrl: target.platformPostUrl,
              postedAt: iso(target.postedAt),
              error: target.error,
              attempts: target.attempts,
            })),
            source: post.source as PostOutput["source"],
            externalSubmissionId: post.externalSubmissionId,
            createdAt: DateTime.formatIso(post.createdAt),
            updatedAt: DateTime.formatIso(post.updatedAt),
          };
        });
      };

      const decodePosts = Schema.decodeUnknownSync(Schema.Array(PostRow));
      const findPost = SqlSchema.findOneOption({
        Request: Schema.Struct({
          workspaceId: Schema.String,
          id: Schema.String,
        }),
        Result: PostRow,
        execute: ({ workspaceId, id }) =>
          sql`SELECT id, workspace_id, status, content, source, external_submission_id, created_at, updated_at,
                  draft_version, draft_revision_id, selected_revision_id,
                  (SELECT r.content FROM post_revisions r WHERE r.id = posts.selected_revision_id) AS selected_content,
                  (SELECT r.target_plan FROM post_revisions r WHERE r.id = posts.draft_revision_id) AS draft_targets
              FROM posts WHERE workspace_id = ${workspaceId} AND id = ${id} AND deleted_at IS NULL`,
      });
      const findTargets = SqlSchema.findAll({
        Request: Schema.Array(Schema.String),
        Result: TargetRow,
        execute: (postIds) =>
          postIds.length === 0
            ? sql`SELECT id, post_id, connection_id, group_id, settings, scheduled_at, status, revision_id,
                         platform_post_id, platform_post_url, posted_at, error, attempts
                  FROM post_targets WHERE false`
            : sql`SELECT id, post_id, connection_id, group_id, settings, scheduled_at, status, revision_id,
                         platform_post_id, platform_post_url, posted_at, error, attempts
                  FROM post_targets WHERE post_id IN ${sql.in(postIds)} AND superseded_at IS NULL ORDER BY created_at`,
      });

      const get = Effect.fn("PostService.get")(function* (
        workspaceId: WorkspaceId,
        id: string
      ) {
        const post = yield* findPost({ workspaceId, id }).pipe(Effect.orDie);
        if (Option.isNone(post)) {
          return yield* new NotFoundError({
            message: "Post not found",
            resource: "post",
          });
        }
        const targets = yield* findTargets([id]).pipe(Effect.orDie);
        return hydrate([post.value], targets)[0] as PostOutput;
      });

      const list = Effect.fn("PostService.list")(function* (input: {
        readonly workspaceId: WorkspaceId;
        readonly limit: number;
        readonly offset: number;
        readonly status?: string;
      }) {
        const { workspaceId, limit, offset } = input;
        const statuses = parseStatuses(input.status);
        const active = sql`workspace_id = ${workspaceId} AND deleted_at IS NULL`;
        const where = statuses
          ? sql`${active} AND status IN ${sql.in(statuses)}`
          : active;
        // Use a single snapshot even when the requested page is empty.
        const rows = yield* sql<Record<string, unknown>>`
          SELECT page.*, totals.total FROM
          (SELECT count(*)::text AS total FROM posts WHERE ${where}) totals
          LEFT JOIN (
            SELECT id, workspace_id, status, content, source, external_submission_id, created_at, updated_at,
              draft_version, draft_revision_id, selected_revision_id,
              (SELECT r.content FROM post_revisions r WHERE r.id = posts.selected_revision_id) AS selected_content,
              (SELECT r.target_plan FROM post_revisions r WHERE r.id = posts.draft_revision_id) AS draft_targets
            FROM posts WHERE ${where}
            ORDER BY created_at DESC, id COLLATE "C" LIMIT ${limit} OFFSET ${offset}
          ) page ON true ORDER BY page.created_at DESC, page.id COLLATE "C"`.pipe(
          Effect.orDie
        );
        const posts = rows[0]?.id == null ? [] : decodePosts(rows);
        const targets = posts.length
          ? yield* findTargets(posts.map((post) => post.id)).pipe(Effect.orDie)
          : [];
        return {
          data: hydrate(posts, targets),
          total: Number(rows[0]?.total ?? 0),
          limit: input.limit,
          offset: input.offset,
        };
      });

      const validate = Effect.fn("PostService.validate")(function* (
        workspaceId: WorkspaceId,
        value: PostWriteInput
      ) {
        const issues = [
          ...validateContentGraph({ groups: value.groups }, value.targets),
        ];
        if (value.targets.length === 0 && postRequiresTarget(value.intent)) {
          issues.push({
            path: "targets",
            message: "At least one target is required",
          });
        }
        const connectionIds = value.targets.map(
          (target) => target.connectionId
        );
        const rows =
          connectionIds.length === 0
            ? []
            : yield* SqlSchema.findAll({
                Request: Schema.Void,
                Result: ConnectionPlatform,
                execute:
                  () => sql`SELECT id, platform, profile_id, metadata->>'linkedinTargetType' AS account_type FROM active_connections
                WHERE workspace_id = ${workspaceId} AND id IN ${sql.in(connectionIds)}`,
              })(undefined).pipe(Effect.orDie);
        const connectionsById = new Map(rows.map((row) => [row.id, row]));
        const segmentsByGroup = new Map(
          value.groups.map((group) => [group.id, group.segments])
        );
        const isSubmitting = (scheduledAt: string | null) =>
          value.intent !== "draft" &&
          (value.intent !== undefined || scheduledAt !== null);
        const checkSpotlight =
          value.intent !== "draft" || value.submitForReview;
        const mediaToCheck = new Set<string>();
        const submittedGroups = new Set<string>();
        for (const target of value.targets) {
          if (isSubmitting(target.scheduledAt) || value.submitForReview) {
            submittedGroups.add(target.groupId);
          } else if (
            !(target.settings.platform === "SNAPCHAT" && checkSpotlight)
          ) {
            continue;
          }
          if (
            target.settings.platform === "SNAPCHAT" ||
            target.settings.platform === "FARCASTER" ||
            target.settings.platform === "BLUESKY" ||
            target.settings.platform === "GOOGLE_BUSINESS" ||
            target.settings.platform === "FACEBOOK" ||
            target.settings.platform === "TIKTOK" ||
            target.settings.platform === "INSTAGRAM" ||
            target.settings.platform === "PINTEREST" ||
            target.settings.platform === "LINKEDIN" ||
            target.settings.platform === "TWITTER" ||
            target.settings.platform === "THREADS"
          ) {
            for (const segment of segmentsByGroup.get(target.groupId) ?? []) {
              for (const ref of segment.media) {
                mediaToCheck.add(ref.id);
              }
            }
          } else if (target.settings.platform === "YOUTUBE") {
            const media = segmentsByGroup.get(target.groupId)?.[0]?.media[0];
            if (media) {
              mediaToCheck.add(media.id);
            }
          }
        }
        const covers: {
          path: string;
          reference: typeof MediaRefInput.Type;
        }[] = [];
        value.groups.forEach((group, g) => {
          if (!submittedGroups.has(group.id)) {
            return;
          }
          group.segments.forEach((segment, s) => {
            segment.media.forEach((reference, m) => {
              if (!hasVideoCover(reference)) {
                return;
              }
              mediaToCheck.add(reference.id);
              if (reference.thumbnailMediaId) {
                mediaToCheck.add(reference.thumbnailMediaId);
              }
              covers.push({
                reference,
                path: `groups[${g}].segments[${s}].media[${m}]`,
              });
            });
          });
        });
        const mediaRows = mediaToCheck.size
          ? yield* sql<
              FacebookStoryMedia & { id: string; url: string }
            >`SELECT id,url,media_type,mime_type,size_bytes,width,height,duration_seconds,alt_text
          FROM media WHERE workspace_id=${workspaceId} AND id IN ${sql.in([...mediaToCheck])} AND status='ready' AND deleted_at IS NULL`.pipe(
              Effect.orDie
            )
          : [];
        const mediaById = new Map(mediaRows.map((item) => [item.id, item]));
        const mediaType = (ref: { id: string }) =>
          mediaById.get(ref.id)?.mediaType.toUpperCase();
        for (const { reference, path } of covers) {
          const message = videoCoverIssue(reference, mediaById);
          if (message) {
            issues.push({ path, message });
          }
        }
        value.targets.forEach((target, index) => {
          const segments = segmentsByGroup.get(target.groupId) ?? [];
          const submitting = isSubmitting(target.scheduledAt);
          if (
            (submitting || value.submitForReview) &&
            target.settings.platform === "THREADS"
          ) {
            const issue = threadsSequenceIssue(
              segments,
              (ref) => mediaById.get(ref.id)?.mediaType
            );
            if (issue) {
              issues.push({
                path: `targets[${index}].groupId`,
                message: issue,
              });
            }
            const message = threadsPreviewIssue(
              target.settings.values.previewLink,
              Boolean(segments[0]?.media.length)
            );
            if (message) {
              issues.push({
                path: `targets[${index}].settings.values.previewLink`,
                message,
              });
            }
          }
          if (
            (submitting || value.submitForReview) &&
            target.settings.platform === "LINKEDIN"
          ) {
            const attachments = (segments[0]?.media ?? []).map((ref) => {
              const row = mediaById.get(ref.id);
              return {
                mediaType: row?.mediaType,
                sizeBytes: row?.sizeBytes,
                altText: ref.altText ?? row?.altText,
              };
            });
            const issue = linkedInContentIssue(
              target.settings.values,
              attachments,
              segments[0]?.text ?? ""
            );
            if (issue) {
              issues.push({
                path: "targets[" + index + "].settings.values." + issue.field,
                message: issue.message,
              });
            } else {
              const message =
                linkedInMediaIssue(attachments) ??
                linkedInCommentaryIssue(segments[0]?.text ?? "");
              if (message) {
                issues.push({ path: `targets[${index}].groupId`, message });
              }
            }
          }
          const thread = threadIssue(target.settings.platform, segments.length);
          if ((submitting || value.submitForReview) && thread) {
            issues.push({ path: `targets[${index}].groupId`, message: thread });
          }
          if (
            (submitting || value.submitForReview) &&
            target.settings.platform === "FARCASTER"
          ) {
            const cast = segments[0];
            const message = castIssue(
              cast?.text ?? "",
              cast?.media.map((ref) => mediaById.get(ref.id)) ?? []
            );
            if (message) {
              issues.push({ path: "targets[" + index + "].groupId", message });
            }
          }
          const connection = connectionsById.get(target.connectionId);
          const platform = connection?.platform;
          if (!platform) {
            issues.push({
              path: `targets[${index}].connectionId`,
              message: "Connection does not exist in this workspace",
            });
          } else if (platform !== target.settings.platform) {
            issues.push({
              path: `targets[${index}].settings.platform`,
              message: "Provider settings do not match the connection platform",
            });
          }
          if (
            (submitting || value.submitForReview) &&
            target.settings.platform === "BLUESKY"
          ) {
            const issue = blueskySequenceIssue(
              segments,
              (ref) => mediaById.get(ref.id)?.mediaType
            );
            if (issue) {
              issues.push({
                path: `targets[${index}].groupId`,
                message: issue,
              });
            }
            const message = blueskyCardIssue(
              target.settings.values.card,
              Boolean(segments[0]?.media.length)
            );
            if (message) {
              issues.push({
                path: `targets[${index}].settings.values.card`,
                message,
              });
            }
            if (target.settings.values.replyDisabled) {
              issues.push({
                path: `targets[${index}].settings.values.replyDisabled`,
                message: "Bluesky reply restrictions are unavailable",
              });
            }
          }
          if (
            (submitting || value.submitForReview) &&
            connection?.platform === "LINKEDIN" &&
            target.settings.platform === "LINKEDIN"
          ) {
            const message = linkedInAudienceIssue(
              target.settings.values.visibility,
              isLinkedInPage(connection.profileId, connection.accountType)
            );
            if (message) {
              issues.push({
                path: `targets[${index}].settings.values.visibility`,
                message,
              });
            }
          }
          if (target.settings.platform === "FACEBOOK") {
            if (submitting) {
              const values = target.settings.values;
              const issue = values.shareToStory
                ? (facebookStoryIssue(values, segments) ??
                  facebookStoryMediaIssue(
                    mediaById.get(segments[0].media[0].id)
                  ))
                : facebookLinkIssue(values.destinationLink, segments);
              if (issue) {
                const field = values.shareToStory
                  ? "shareToStory"
                  : "destinationLink";
                issues.push({
                  path: `targets[${index}].settings.values.${field}`,
                  message: issue,
                });
              } else if (!values.shareToStory) {
                const message = facebookFeedMediaIssue(
                  (segments[0]?.media ?? []).map(
                    (ref) => mediaById.get(ref.id)?.mediaType
                  )
                );
                if (message) {
                  issues.push({ path: `targets[${index}].groupId`, message });
                }
              }
            }
            const message = facebookPageAudienceIssue(
              target.settings.values.privacy,
              { intent: value.intent, scheduledAt: target.scheduledAt }
            );
            if (message) {
              issues.push({
                path: `targets[${index}].settings.values.privacy`,
                message,
              });
            }
          }
          if (target.settings.platform === "SNAPCHAT" && checkSpotlight) {
            const first = segments[0];
            const reference = first?.media[0];
            const video = reference && mediaById.get(reference.id);
            if (
              segments.length !== 1 ||
              first?.media.length !== 1 ||
              video?.mediaType !== "video" ||
              !spotlightFileValid(video.mimeType, Number(video.sizeBytes)) ||
              (video.durationSeconds !== null &&
                !spotlightDurationValid(Number(video.durationSeconds))) ||
              spotlightLength(first.text) > spotlightLimits.maxDescription
            ) {
              issues.push({
                path: `targets[${index}].settings`,
                message:
                  "Spotlight requires one ready MP4 video (5–300 seconds, up to 280 MiB) and a description of at most 160 characters",
              });
            }
          }
          if (
            target.settings.platform === "PINTEREST" &&
            value.intent !== "draft" &&
            !target.settings.values.boardId
          ) {
            issues.push({
              path: `targets[${index}].settings.values.boardId`,
              message:
                "Select a Pinterest board before scheduling or publishing",
            });
          } else if (
            target.settings.platform === "PINTEREST" &&
            (submitting || value.submitForReview)
          ) {
            const message = pinterestContentIssue(
              segments,
              (ref) => mediaById.get(ref.id)?.mediaType
            );
            if (message) {
              issues.push({ path: `targets[${index}].groupId`, message });
            }
          }
          if (
            target.settings.platform === "GOOGLE_BUSINESS" &&
            (submitting || value.submitForReview)
          ) {
            for (const message of googleBusinessSubmissionIssues(
              target.settings.values,
              segments,
              (ref) => mediaById.get(ref.id)?.mediaType
            )) {
              issues.push({ path: `targets[${index}].settings`, message });
            }
          }
          if (
            target.settings.platform === "TIKTOK" &&
            (submitting || value.submitForReview)
          ) {
            const segment = segments[0];
            const message = tikTokSubmissionIssue(
              segment,
              segment?.media.map(mediaType) ?? [],
              target.settings.values
            );
            if (message) {
              issues.push({ path: `targets[${index}].settings`, message });
            }
          }
          if (
            target.settings.platform === "INSTAGRAM" &&
            (submitting ||
              value.submitForReview ||
              (value.intent !== "draft" && target.settings.values.shareToStory))
          ) {
            const segment = segments[0];
            const types = segment?.media.map(mediaType) ?? [];
            const message =
              instagramContentIssue(
                target.settings.values,
                segments,
                types[0] ?? null
              ) ??
              (submitting || value.submitForReview
                ? instagramPostIssues(segment?.text ?? "", types)[0]
                : undefined);
            if (message) {
              issues.push({ path: `targets[${index}].settings`, message });
            }
          }
          if (
            target.settings.platform === "YOUTUBE" &&
            (submitting || value.submitForReview)
          ) {
            const message = youtubeContentIssue(
              segments,
              mediaType,
              target.settings.values.ageRestriction
            );
            if (message) {
              issues.push({ path: `targets[${index}].settings`, message });
            }
          }
          if (
            target.settings.platform === "TWITTER" &&
            value.intent !== "draft"
          ) {
            const content =
              submitting || value.submitForReview
                ? segments.map((segment, position) => {
                    const media = segment.media.map((ref) => {
                      const row = mediaById.get(ref.id);
                      return {
                        mediaType: row?.mediaType.toUpperCase() ?? "",
                        mimeType: row?.mimeType,
                        url: row?.url,
                      };
                    });
                    const errors = media.some((item) => !item.mediaType)
                      ? ["Every X attachment must be ready in this workspace"]
                      : twitterMediaErrors(media);
                    for (const message of errors) {
                      issues.push({
                        path: `targets[${index}].groupId`,
                        message: `Post ${position + 1}: ${message}`,
                      });
                    }
                    return { text: segment.text, media };
                  })
                : segments;
            for (const message of validateTwitterContent(
              target.settings.values,
              content
            )) {
              issues.push({ path: `targets[${index}].settings`, message });
            }
          }
          if (
            target.scheduledAt !== null &&
            Number.isNaN(Date.parse(target.scheduledAt))
          ) {
            issues.push({
              path: `targets[${index}].scheduledAt`,
              message: "scheduledAt must be an absolute UTC timestamp",
            });
          }
        });
        if (issues.length > 0) {
          return yield* new ValidationError({
            message: "Invalid post graph",
            issues,
          });
        }
      });

      const write = Effect.fn("PostService.write")(function* (input: {
        readonly workspaceId: WorkspaceId;
        readonly postId?: string;
        readonly actor: PostActor;
        readonly value: PostWriteInput;
      }) {
        yield* validate(input.workspaceId, input.value);
        if (!rolePermissions[input.actor.role].createPost) {
          return yield* new ConflictError({
            message: "Role cannot create posts",
            resource: "post",
          });
        }
        const postId = input.postId ?? makeId(PostId);
        const fingerprint = yield* requestFingerprint({
          ...input.value,
          // Legacy hashes collapsed dated drafts and implicit schedules. Neither
          // can safely replay an ambiguous legacy key, even after later edits.
          intent:
            (input.value.intent === undefined ||
              input.value.intent === "draft") &&
            input.value.targets.some((target) => target.scheduledAt !== null)
              ? input.value.intent === "draft"
                ? "dated_draft"
                : "implicit_schedule"
              : (input.value.intent ?? "draft"),
          source: input.value.source ?? "api",
          submitForReview: input.value.submitForReview ?? false,
          replaceSelectedRevision: input.value.replaceSelectedRevision ?? false,
        });
        const persistedPostId = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.requireActive(input.workspaceId);
              if (
                !input.postId &&
                input.value.externalSubmissionId !== undefined
              ) {
                // Serialize the absence check too: there is no post row to lock
                // until the first submission with this workspace/key commits.
                const submissionLock = JSON.stringify([
                  "post-submission",
                  input.workspaceId,
                  input.value.externalSubmissionId,
                ]);
                yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${submissionLock}, 0))`;
                const duplicates = yield* sql<{
                  id: string;
                  deletedAt: Date | null;
                  creationFingerprint: string | null;
                }>`SELECT id, deleted_at, creation_fingerprint FROM posts
              WHERE workspace_id = ${input.workspaceId}
                AND external_submission_id = ${input.value.externalSubmissionId}`;
                if (duplicates[0]) {
                  if (duplicates[0].deletedAt !== null) {
                    return yield* new ConflictError({
                      message:
                        "This submission ID belongs to a deleted post. Use a new submission ID.",
                      resource: "post",
                    });
                  }
                  if (duplicates[0].creationFingerprint !== fingerprint) {
                    return yield* new ConflictError({
                      resource: "post",
                      message:
                        "This submission ID was already used with a different or legacy request. Check the existing post before using a new submission ID.",
                    });
                  }
                  return duplicates[0].id;
                }
              }
              if (!input.postId) {
                yield* quota.charge({
                  workspaceId: input.workspaceId,
                  resource: "monthlyPosts",
                  idempotencyKey: `post:${postId}`,
                });
                yield* sql`INSERT INTO posts
              (id, workspace_id, status, content, created_by_member_id, source, external_submission_id, creation_fingerprint)
              VALUES (${postId}, ${input.workspaceId}, 'draft',
                ${JSON.stringify({ groups: input.value.groups })}::jsonb, ${input.actor.memberId},
                ${input.value.source ?? "api"}, ${input.value.externalSubmissionId ?? null}, ${fingerprint})`;
              }
              const rows = yield* sql<{
                status: string;
                draftVersion: number;
              }>`SELECT status, draft_version
            FROM posts WHERE id = ${postId} AND workspace_id = ${input.workspaceId}
              AND deleted_at IS NULL FOR UPDATE`;
              const previous = rows[0];
              if (!previous) {
                return yield* new NotFoundError({
                  message: "Post not found",
                  resource: "post",
                });
              }
              if (
                input.value.expectedDraftVersion !== undefined &&
                input.value.expectedDraftVersion !== previous.draftVersion
              ) {
                return yield* new ConflictError({
                  message: "The draft changed. Reload it before saving again.",
                  resource: "post",
                });
              }
              const reviews = yield* sql<{
                id: string;
              }>`SELECT id FROM post_reviews WHERE post_id = ${postId}`;
              const { intent, targets } = input.value;
              const savingDraft =
                intent === "draft" ||
                (intent === undefined &&
                  targets.every((target) => target.scheduledAt === null));
              const select =
                !input.postId ||
                input.value.replaceSelectedRevision === true ||
                ((!savingDraft || reviews.length === 0) &&
                  (previous.status === "draft" ||
                    previous.status === "changes_requested"));
              if (!select && input.value.submitForReview) {
                return yield* new ConflictError({
                  resource: "review",
                  message:
                    "Replace the selected publication explicitly before submitting the newer draft for approval.",
                });
              }
              // A draft save never resubmits a withdrawn or rejected revision.
              // Explicit replacement of a reviewed plan still needs fresh approval.
              const requiresReview =
                select &&
                (input.value.submitForReview === true ||
                  (input.actor.role === "editor" && !savingDraft) ||
                  reviews.length > 0);
              // Approval enqueues undated targets immediately. A draft or an
              // incomplete schedule must never acquire that delivery intent.
              if (requiresReview) {
                if (
                  (intent === "draft" && input.value.submitForReview) ||
                  targets.some((target) =>
                    intent === "publish_now"
                      ? target.scheduledAt !== null
                      : target.scheduledAt === null
                  )
                ) {
                  return yield* new ConflictError({
                    resource: "review",
                    message:
                      "Choose publish_now without a schedule or supply a schedule for every target before requesting approval.",
                  });
                }
                if (savingDraft) {
                  yield* validate(input.workspaceId, {
                    ...input.value,
                    intent: "schedule",
                    submitForReview: true,
                  });
                }
              }
              const oldTargets = select
                ? yield* assertReplaceablePlan(postId).pipe(
                    Effect.provideService(SqlClient.SqlClient, sql)
                  )
                : [];
              const revisionId = yield* appendPostRevision({
                postId,
                previousVersion: previous.draftVersion,
                actor: input.actor,
                value: input.value,
              }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
              if (!select) {
                return postId;
              }
              for (const target of oldTargets) {
                yield* jobs.cancel(`publish-target:${target.id}`);
              }
              yield* sql`UPDATE post_targets SET superseded_at = now()
            WHERE post_id = ${postId} AND superseded_at IS NULL`;
              const publishImmediately =
                input.value.intent === "publish_now" && !requiresReview;
              const status = requiresReview
                ? "pending_review"
                : input.value.intent === "draft"
                  ? "draft"
                  : publishImmediately
                    ? "publishing"
                    : input.value.targets.some(
                          (target) => target.scheduledAt !== null
                        )
                      ? "scheduled"
                      : "draft";
              yield* sql`UPDATE posts SET selected_revision_id = ${revisionId}, status = ${status}::post_status
            WHERE id = ${postId}`;
              for (const target of input.value.targets) {
                const targetId = makeId(PostTargetId);
                const persisted = yield* sql<{
                  id: typeof PostTargetId.Type;
                }>`INSERT INTO post_targets
              (id, post_id, revision_id, connection_id, group_id, settings, scheduled_at, status)
              VALUES (${targetId}, ${postId}, ${revisionId}, ${target.connectionId}, ${target.groupId},
                ${JSON.stringify(target.settings)}::jsonb,
                ${target.scheduledAt ? new Date(target.scheduledAt) : null}, 'pending')
              ON CONFLICT (post_id, connection_id) DO UPDATE SET
                revision_id = EXCLUDED.revision_id, group_id = EXCLUDED.group_id,
                settings = EXCLUDED.settings, scheduled_at = EXCLUDED.scheduled_at,
                superseded_at = NULL, status = 'pending', error = NULL
              WHERE (post_targets.attempts = 0 OR post_targets.retry_safe) AND post_targets.provider_state = '{}'::jsonb
                AND post_targets.status IN ('pending', 'failed') AND post_targets.platform_post_id IS NULL AND post_targets.posted_at IS NULL
              RETURNING id`;
                if (!persisted[0]) {
                  return yield* new ConflictError({
                    message:
                      "A previous publication for this connection has already started",
                    resource: "post_target",
                  });
                }
                if (
                  !requiresReview &&
                  input.value.intent !== "draft" &&
                  (target.scheduledAt || publishImmediately)
                ) {
                  yield* jobs.enqueue({
                    workspaceId: input.workspaceId,
                    payload: {
                      _tag: "PublishTarget",
                      targetId: persisted[0].id,
                      revisionId,
                    },
                    runAt: publishImmediately
                      ? new Date()
                      : new Date(target.scheduledAt as string),
                    idempotencyKey: `publish-target:${persisted[0].id}`,
                  });
                }
              }
              if (requiresReview) {
                const fingerprint = yield* Effect.promise(() =>
                  contentFingerprint({
                    groups: input.value.groups,
                    targets: input.value.targets,
                  })
                );
                const reviewId =
                  reviews[0]?.id ??
                  `post_review_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
                yield* sql`INSERT INTO post_reviews
              (id, workspace_id, post_id, revision_id, status, content_fingerprint, submitted_by_member_id)
              VALUES (${reviewId}, ${input.workspaceId}, ${postId}, ${revisionId}, 'pending', ${fingerprint}, ${input.actor.memberId})
              ON CONFLICT (post_id) DO UPDATE SET revision_id = EXCLUDED.revision_id,
                status = 'pending', content_fingerprint = EXCLUDED.content_fingerprint,
                submitted_by_member_id = EXCLUDED.submitted_by_member_id, resolved_by_member_id = NULL, resolved_at = NULL`;
                yield* sql`INSERT INTO review_activity
              (id, workspace_id, post_id, review_id, actor_member_id, activity_type, comment)
              VALUES (${`review_activity_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`},
                ${input.workspaceId}, ${postId}, ${reviewId}, ${input.actor.memberId}, 'review.submitted', NULL)`;
              }
              return postId;
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
        return yield* get(input.workspaceId, persistedPostId);
      });

      const create = (input: {
        readonly workspaceId: WorkspaceId;
        readonly actor: PostActor;
        readonly value: PostWriteInput;
      }) => write(input);
      const update = (input: {
        readonly workspaceId: WorkspaceId;
        readonly postId: string;
        readonly actor: PostActor;
        readonly value: PostWriteInput;
      }) => write({ ...input, postId: input.postId });
      const remove = Effect.fn("PostService.remove")(
        function* (workspaceId: WorkspaceId, id: string) {
          const rows = yield* sql<{
            id: string;
          }>`UPDATE posts SET deleted_at = now()
          WHERE id = ${id} AND workspace_id = ${workspaceId} AND deleted_at IS NULL RETURNING id`.pipe(
            Effect.orDie
          );
          if (rows.length === 0) {
            return yield* new NotFoundError({
              message: "Post not found",
              resource: "post",
            });
          }
          const targets = yield* sql<{
            id: string;
          }>`SELECT id FROM post_targets WHERE post_id = ${id}`.pipe(
            Effect.orDie
          );
          for (const target of targets) {
            yield* jobs.cancel(`publish-target:${target.id}`);
          }
        },
        (effect) =>
          sql
            .withTransaction(effect)
            .pipe(Effect.catchTag("SqlError", Effect.die))
      );
      const retryTarget = Effect.fn("PostService.retryTarget")(
        function* (input: {
          readonly workspaceId: WorkspaceId;
          readonly postId: string;
          readonly targetId: string;
        }) {
          yield* sql
            .withTransaction(
              Effect.gen(function* () {
                const parents = yield* sql<{ id: string }>`SELECT id FROM posts
            WHERE id = ${input.postId} AND workspace_id = ${input.workspaceId}
              AND deleted_at IS NULL FOR UPDATE`;
                if (!parents[0]) {
                  return yield* new NotFoundError({
                    message: "Post not found",
                    resource: "post",
                  });
                }
                const rows = yield* sql<{
                  revisionId: PostRevisionId;
                }>`UPDATE post_targets SET status = 'pending', error = NULL
            WHERE id = ${input.targetId} AND post_id = ${input.postId} AND status = 'failed'
              AND superseded_at IS NULL AND ((attempts = 0 AND provider_state = '{}'::jsonb AND platform_post_id IS NULL AND posted_at IS NULL) OR retry_safe)
            RETURNING revision_id`;
                if (!rows[0]) {
                  return yield* new ConflictError({
                    message:
                      "This target cannot be retried safely. Reconcile its provider outcome before retrying.",
                    resource: "post_target",
                  });
                }
                yield* jobs.enqueue({
                  workspaceId: input.workspaceId,
                  payload: {
                    _tag: "PublishTarget",
                    targetId: input.targetId as typeof PostTargetId.Type,
                    revisionId: rows[0].revisionId,
                  },
                  runAt: new Date(),
                  idempotencyKey: `publish-target:${input.targetId}`,
                });
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
          const post = yield* get(input.workspaceId, input.postId);
          return post.targets.find(
            (target) => target.id === input.targetId
          ) as PostOutput["targets"][number];
        }
      );
      const updateTarget = Effect.fn("PostService.updateTarget")(
        function* (input: {
          readonly workspaceId: WorkspaceId;
          readonly postId: string;
          readonly targetId: string;
          readonly groupId?: string;
          readonly settings?: typeof PlatformSettings.Type;
          readonly scheduledAt?: string | null;
          readonly actor: PostActor;
        }) {
          // Target changes are a revision selection, never an in-place mutation of
          // a payload a worker or reviewer may already have read.
          let connectionId = "";
          const result = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* sql`SELECT id FROM posts WHERE id = ${input.postId}
            AND workspace_id = ${input.workspaceId} AND deleted_at IS NULL FOR UPDATE`;
                const post = yield* get(input.workspaceId, input.postId);
                if (post.hasUnselectedChanges) {
                  return yield* new ConflictError({
                    message:
                      "The draft differs from the selected publication. Replace its plan explicitly before editing a target.",
                    resource: "post_target",
                  });
                }
                const target = post.targets.find(
                  (entry) => entry.id === input.targetId
                );
                if (!target) {
                  return yield* new NotFoundError({
                    message: "Target not found",
                    resource: "post_target",
                  });
                }
                connectionId = target.connectionId;
                // Replacing the plan cancels every job, so keep the post's
                // current intent or a rescheduled post would silently unschedule.
                const intent: PostWriteInput["intent"] =
                  post.status === "publishing"
                    ? "publish_now"
                    : post.status === "scheduled"
                      ? "schedule"
                      : "draft";
                return yield* write({
                  workspaceId: input.workspaceId,
                  postId: input.postId,
                  actor: input.actor,
                  value: {
                    groups: post.groups,
                    expectedDraftVersion: post.draftVersion,
                    replaceSelectedRevision: true,
                    intent,
                    targets: post.targets.map((entry) => ({
                      connectionId: entry.connectionId,
                      groupId:
                        entry.id === input.targetId
                          ? (input.groupId ?? entry.groupId)
                          : entry.groupId,
                      settings:
                        entry.id === input.targetId
                          ? (input.settings ?? entry.settings)
                          : entry.settings,
                      scheduledAt:
                        entry.id === input.targetId &&
                        input.scheduledAt !== undefined
                          ? input.scheduledAt
                          : entry.scheduledAt,
                    })),
                  },
                });
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
          return result.targets.find(
            (target) => target.connectionId === connectionId
          )!;
        }
      );
      // The caller locks the post and checks the selected revision first.
      // Saved drafts can contain incomplete settings and unavailable media.
      const validateSelected = Effect.fn("PostService.validateSelected")(
        function* (
          workspaceId: WorkspaceId,
          postId: string,
          intent: "schedule" | "publish_now"
        ) {
          const post = yield* get(workspaceId, postId);
          if (
            intent === "schedule" &&
            post.targets.some((target) => target.scheduledAt === null)
          ) {
            return yield* new ConflictError({
              resource: "review",
              message:
                "Schedule every target or explicitly request immediate publication with the post write.",
            });
          }
          yield* validate(workspaceId, {
            groups: post.selectedGroups ?? post.groups,
            intent,
            targets: post.targets.map(
              ({ connectionId, groupId, settings, scheduledAt }) => ({
                connectionId,
                groupId,
                settings,
                scheduledAt: intent === "schedule" ? scheduledAt : null,
              })
            ),
          }).pipe(
            Effect.mapError(
              (error) =>
                new ConflictError({
                  resource: "post",
                  message: error.issues[0]?.message ?? error.message,
                })
            )
          );
        }
      );
      const publishNow = Effect.fn("PostService.publishNow")(function* (input: {
        workspaceId: WorkspaceId;
        postId: string;
        actor: PostActor;
      }) {
        if (!rolePermissions[input.actor.role].publishDirect) {
          return yield* new ConflictError({
            message: "Role cannot publish directly",
            resource: "post",
          });
        }
        const authoritativeStatus = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const posts = yield* sql<{
                status: PostOutput["status"];
                draftRevisionId: string | null;
                selectedRevisionId: PostRevisionId | null;
              }>`SELECT status, draft_revision_id, selected_revision_id FROM posts
                WHERE id = ${input.postId} AND workspace_id = ${input.workspaceId}
                  AND deleted_at IS NULL FOR UPDATE`;
              if (!posts[0]) {
                return yield* new NotFoundError({
                  message: "Post not found",
                  resource: "post",
                });
              }
              if (
                posts[0].status === "publishing" ||
                posts[0].status === "published"
              ) {
                return posts[0].status;
              }
              if (posts[0].draftRevisionId !== posts[0].selectedRevisionId) {
                return yield* new ConflictError({
                  message:
                    "Replace the selected publication explicitly before publishing the newer draft.",
                  resource: "post",
                });
              }
              const pendingReviews = yield* sql<{
                id: string;
              }>`SELECT id FROM post_reviews
                WHERE post_id = ${input.postId} AND status <> 'approved'`;
              if (pendingReviews.length > 0) {
                return yield* new ConflictError({
                  message: "This publication requires approval",
                  resource: "post",
                });
              }
              const targets = yield* assertReplaceablePlan(input.postId).pipe(
                Effect.provideService(SqlClient.SqlClient, sql)
              );
              if (targets.length === 0) {
                return yield* new NotFoundError({
                  message: "Publish targets not found",
                  resource: "post",
                });
              }
              yield* validateSelected(
                input.workspaceId,
                input.postId,
                "publish_now"
              );
              yield* sql`UPDATE posts SET status = 'publishing'
                WHERE id = ${input.postId}`;
              yield* sql`UPDATE post_targets SET scheduled_at = NULL,
                status = 'pending', error = NULL WHERE post_id = ${input.postId} AND superseded_at IS NULL`;
              for (const target of targets) {
                yield* jobs.enqueue({
                  workspaceId: input.workspaceId,
                  payload: {
                    _tag: "PublishTarget",
                    targetId: target.id as typeof PostTargetId.Type,
                    revisionId: posts[0].selectedRevisionId ?? undefined,
                  },
                  runAt: new Date(),
                  idempotencyKey: `publish-target:${target.id}`,
                });
              }
              return "publishing" as const;
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
        const post = yield* get(input.workspaceId, input.postId);
        return post.status === "draft"
          ? { ...post, status: authoritativeStatus }
          : post;
      });
      return PostService.of({
        list,
        get,
        create,
        update,
        remove,
        retryTarget,
        validateSelected,
        updateTarget,
        publishNow,
      });
    })
  );
}
