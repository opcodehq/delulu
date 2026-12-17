import { POST_PUBLISH_FAILED, POST_PUBLISHED } from "@delulu/analytics/events";
import { getConnection } from "@delulu/connections";
import { threadIssue } from "@delulu/connections/catalog";
import {
  ConnectionStore,
  canResumePublish,
  confirmedPublication,
  resumableSegmentCount,
  runPublish,
  tikTokHandoff,
} from "@delulu/connections/worker";
import {
  PostCompletion,
  rollupPostStatus,
  type TokenCipher,
} from "@delulu/core";
import {
  type FacebookStoryMedia,
  facebookStoryMediaIssue,
} from "@delulu/core/publishing/facebook";
import type {
  ProviderSetting,
  SocialPublishInputType,
  SocialType,
} from "@delulu/core/publishing/post";
import { validateTwitterContent } from "@delulu/core/publishing/twitter";
import {
  videoCoverIssue,
  videoCoverUrl,
} from "@delulu/core/publishing/video-cover";
import { makePostgresConnectionStore } from "@delulu/db";
import { getPlanLimits } from "@delulu/payments";
import {
  type DurableJob,
  EntitlementPolicy,
  JobService,
  lockBillingAccount,
  WorkspaceWebhookConfig,
  workspaceSubscriptionActive,
} from "@delulu/services";
import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { resolveMediaUrls } from "./resolve-media-urls";

const providerSettings = (
  connectionId: string,
  settings: unknown
): ProviderSetting | undefined => {
  if (!settings || typeof settings !== "object") {
    return undefined;
  }
  const value = settings as { platform?: SocialType; values?: unknown };
  if (
    !value.platform ||
    value.platform === "DEFAULT" ||
    value.platform === "LENS"
  ) {
    return undefined;
  }
  return {
    socialProviderId: connectionId,
    type: value.platform,
    settings: value.values,
  } as ProviderSetting;
};

type PublishRunner = typeof runPublish;

/**
 * Minimal analytics sink for the publishing executor. The
 * caller injects a `posthog-node`-backed implementation and flushes
 * after the batch; passing it in keeps the pure publish transition testable and
 * lets tests run without any PostHog client. Left undefined ⇒ no-op.
 */
export interface WorkerTelemetry {
  readonly capture: (input: {
    readonly distinctId: string;
    readonly event: string;
    readonly properties?: Record<string, unknown>;
    readonly groups?: Record<string, string>;
  }) => void;
}

// Call with the parent locked so concurrent target completions converge.
const updatePostStatus = Effect.fnUntraced(function* (
  postId: string,
  revisionId: string
) {
  const sql = yield* SqlClient.SqlClient;
  const statuses = yield* sql<{
    status: "pending" | "publishing" | "published" | "failed";
  }>`SELECT status FROM post_targets WHERE post_id = ${postId} AND revision_id = ${revisionId} AND superseded_at IS NULL`;
  const status = rollupPostStatus(statuses.map((entry) => entry.status));
  const updated = yield* sql<{
    workspaceId: string;
  }>`UPDATE posts SET status = ${status}::post_status,
          published_at = CASE WHEN ${status} IN ('published', 'partially_failed') THEN COALESCE(published_at, now()) ELSE published_at END
          WHERE id = ${postId} AND selected_revision_id = ${revisionId} AND deleted_at IS NULL
          AND status IS DISTINCT FROM ${status}::post_status RETURNING workspace_id`;
  const workspaceId = updated[0]?.workspaceId;
  if (
    !(
      workspaceId &&
      (status === "published" ||
        status === "partially_failed" ||
        status === "failed")
    )
  ) {
    return;
  }
  const config = yield* WorkspaceWebhookConfig;
  if (!config.workspaceIds.has(workspaceId)) {
    return;
  }
  const published = statuses.filter(
    (entry) => entry.status === "published"
  ).length;
  const now = new Date();
  // Preparing this intent inside the post transaction makes rollback invisible
  // to the dispatcher. A later explicit retry can produce a new completion.
  yield* (yield* JobService).enqueue({
    workspaceId,
    payload: Schema.decodeUnknownSync(PostCompletion)({
      _tag: "DeliverPostCompletion",
      postId,
      revisionId,
      status,
      published,
      failed: statuses.length - published,
      occurredAt: now.toISOString(),
    }),
    idempotencyKey: `post-completed:${workspaceId}:${crypto.randomUUID()}`,
    runAt: now,
    maxAttempts: 12,
  });
});

interface DeliveryReceipt {
  status: "PUBLISHED";
  result: { platformPostId: string; platformPostUrl: string };
}

function savedHandoff(row: Record<string, unknown>, segmentCount: number) {
  if (row.platform !== "TIKTOK" || segmentCount !== 1) {
    return;
  }
  const settings = providerSettings(String(row.connectionId), row.settings);
  if (settings?.type !== "TIKTOK") {
    return;
  }
  return tikTokHandoff(
    row.providerState as Record<string, unknown> | undefined,
    {
      postId: row.postId,
      connectionId: row.connectionId,
      profileId: row.profileId,
      privacy: settings.settings?.privacy,
    }
  );
}

function savedPublication(
  row: Record<string, unknown>,
  segmentCount: number,
  terminal: boolean
): DeliveryReceipt | undefined {
  const state = row.providerState as Record<string, unknown> | undefined;
  const saved = state?.executionOutcome as
    | Awaited<ReturnType<PublishRunner>>
    | undefined;
  const execution = saved?.status === "PUBLISHED" ? saved.result : undefined;
  // A failed optional thumbnail write can leave a confirmed upload pending
  // retry. A fresh target has no previous attempt to reconcile.
  const retry = row.status === "pending" && Number(row.attempts) > 0;
  if (
    !(
      execution ||
      retry ||
      (row.status === "publishing" && (terminal || row.leaseExpired))
    )
  ) {
    return;
  }
  const result = confirmedPublication(
    String(row.platform),
    row.settings,
    state,
    segmentCount,
    {
      profileId: row.profileId,
      googleBusinessAccount: row.googleBusinessAccount,
      linkedinTargetType: row.linkedinTargetType,
      username: row.username,
      postId: row.postId,
      connectionId: row.connectionId,
      terminal,
    },
    execution
  );
  if (result) {
    return { status: "PUBLISHED", result };
  }
}

const finalizeOutcome = (
  row: Record<string, unknown>,
  outcome:
    | DeliveryReceipt
    | Extract<Awaited<ReturnType<PublishRunner>>, { status: "FAILED" }>,
  mediaIds: string[],
  acquired: number
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const jobs = yield* JobService;
    const targetId = String(row.id);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const parents = yield* sql<{
          id: string;
        }>`SELECT id FROM posts WHERE id = ${row.postId}
            AND workspace_id = ${row.workspaceId} AND selected_revision_id = ${row.revisionId}
            AND deleted_at IS NULL FOR UPDATE`;
        if (!parents[0]) {
          return;
        }
        const [fence] = yield* sql<{
          attempts: number;
          status: string;
          platformPostId: string | null;
        }>`SELECT attempts, status, platform_post_id FROM post_targets
          WHERE id = ${targetId} AND revision_id = ${row.revisionId} AND superseded_at IS NULL FOR UPDATE`;
        if (fence?.attempts !== acquired) {
          throw new Error("Publish attempt was superseded");
        }
        if (fence.status === "published") {
          // Another recovery committed this exact receipt while we waited.
          if (
            outcome.status === "PUBLISHED" &&
            fence.platformPostId === outcome.result.platformPostId
          ) {
            return;
          }
          throw new Error(
            "Publish result conflicts with the committed receipt"
          );
        }
        if (outcome.status === "PUBLISHED") {
          yield* sql`UPDATE post_targets SET status = 'published', platform_post_id = ${outcome.result.platformPostId},
            platform_post_url = ${outcome.result.platformPostUrl}, posted_at = now(), error = NULL WHERE id = ${targetId}`;
          const pendingAutomations = yield* sql<{
            id: string;
            triggers: unknown;
            enabled: boolean;
            profileId: string;
          }>`SELECT a.id, a.triggers, a.enabled, c.profile_id
              FROM automations a
              JOIN connections c ON c.id = a.connection_id
              WHERE a.workspace_id = ${row.workspaceId}
                AND a.connection_id = ${row.connectionId}
                AND EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(a.triggers) AS trigger
                  WHERE (trigger->'pendingPostIds') ? ${row.postId}
                )`;
          for (const automation of pendingAutomations) {
            yield* sql`UPDATE automations
                SET triggers = (
                  SELECT jsonb_agg(
                    CASE
                      WHEN (trigger->'pendingPostIds') ? ${row.postId}
                      THEN trigger || jsonb_build_object(
                        'targetMode', 'specific',
                        'targetPostIds',
                          COALESCE(trigger->'targetPostIds', '[]'::jsonb)
                          || jsonb_build_array(${outcome.result.platformPostId}::text),
                        'pendingPostIds',
                          COALESCE(trigger->'pendingPostIds', '[]'::jsonb)
                          - ${row.postId}
                      )
                      ELSE trigger
                    END
                  )
                  FROM jsonb_array_elements(automations.triggers) AS trigger
                )
                WHERE id = ${automation.id}`;
            yield* sql`INSERT INTO automation_trigger_index
                (automation_id, connection_id, profile_id, media_id, enabled)
                VALUES (
                  ${automation.id},
                  ${row.connectionId},
                  ${automation.profileId},
                  ${outcome.result.platformPostId},
                  ${automation.enabled}
                )
                ON CONFLICT (automation_id, media_id)
                DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`;
            yield* jobs.enqueue({
              workspaceId: String(row.workspaceId),
              payload: {
                _tag: "RepairAutomation",
                profileId: automation.profileId,
                mediaId: outcome.result.platformPostId,
              },
              runAt: new Date(),
              idempotencyKey: `automation-repair:${automation.profileId}:${outcome.result.platformPostId}`,
            });
          }
          if (mediaIds.length > 0) {
            const subscriptions = yield* sql<{
              plan: string;
            }>`SELECT s.plan FROM workspaces w
              JOIN subscriptions s ON s.billing_account_id = w.billing_account_id
              WHERE w.id = ${row.workspaceId}`;
            const retentionDays = getPlanLimits(
              subscriptions[0]?.plan
            ).mediaRetentionDays;
            if (retentionDays !== null) {
              for (const mediaId of new Set(mediaIds)) {
                yield* jobs.enqueue({
                  workspaceId: String(row.workspaceId),
                  payload: { _tag: "ReclaimMedia", mediaId: mediaId as never },
                  runAt: new Date(Date.now() + retentionDays * 86_400_000),
                  idempotencyKey: `reclaim-media:${mediaId}`,
                });
              }
            }
          }
        } else {
          yield* sql`UPDATE post_targets SET status = ${outcome.retryable ? "pending" : "failed"}::target_status,
            error = ${outcome.message}, retry_safe = ${outcome.retryable || outcome.retrySafe === true} WHERE id = ${targetId}`;
        }
        yield* updatePostStatus(String(row.postId), String(row.revisionId));
      })
    );
  });

const loadSelectedTarget = Effect.fnUntraced(function* (
  workspaceId: string,
  targetId: string,
  lock: boolean,
  expectedRevisionId?: string
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<Record<string, unknown>>`
      SELECT t.id, t.post_id, t.connection_id, t.group_id, t.settings, t.revision_id,
             t.provider_state, t.status, t.attempts, t.retry_safe, t.scheduled_at,
             t.updated_at < now() - interval '15 minutes' AS lease_expired,
             (r.target_plan IS NULL OR EXISTS (
               SELECT 1 FROM jsonb_array_elements(r.target_plan) AS plan
               WHERE plan->>'connectionId' = t.connection_id AND plan->>'groupId' = t.group_id
                 AND plan->'settings' = t.settings
             )) AS matches_selection,
             r.content, p.workspace_id, c.platform, c.profile_id, c.username, p.status AS post_status,
             c.metadata->>'googleBusinessAccount' AS google_business_account,
             c.metadata->>'linkedinTargetType' AS linkedin_target_type
      FROM post_targets t JOIN posts p ON p.id = t.post_id
      JOIN connections c ON c.id = t.connection_id AND c.workspace_id = p.workspace_id
      JOIN post_revisions r ON r.id = t.revision_id AND r.post_id = p.id
      WHERE t.id = ${targetId} AND p.workspace_id = ${workspaceId} AND p.deleted_at IS NULL AND t.superseded_at IS NULL
        AND t.revision_id = p.selected_revision_id
        ${lock ? sql`FOR UPDATE OF t` : sql``}`;
  const row = rows[0];
  if (!row) {
    return;
  }
  if (
    (expectedRevisionId !== undefined &&
      expectedRevisionId !== row.revisionId) ||
    row.status === "published" ||
    row.postStatus === "draft" ||
    row.postStatus === "pending_review" ||
    row.postStatus === "changes_requested"
  ) {
    return;
  }
  return row;
});

// A previous alarm may be running while a replacement commits under the
// same target ID. Legacy alarms have no revision ID, so also honor the due time.
function futureDispatch(row: Record<string, unknown>) {
  if (row.status !== "pending" || !row.scheduledAt) {
    return undefined;
  }
  const due = new Date(row.scheduledAt as Date | string).getTime();
  return due > Date.now() ? due : undefined;
}

function segmentMediaIds(segment: {
  media: readonly { id: string; thumbnailMediaId?: string }[];
}) {
  return segment.media.flatMap((item) =>
    item.thumbnailMediaId ? [item.id, item.thumbnailMediaId] : [item.id]
  );
}

const targetMedia = (row: Record<string, unknown>) => {
  const content = row.content as {
    groups: Array<{
      id: string;
      segments: Array<{
        text: string;
        title?: string;
        tags?: string[];
        media: Array<{
          id: string;
          altText?: string;
          thumbnailMediaId?: string;
          thumbnailTimestamp?: number;
        }>;
        delayMinutes?: number;
      }>;
    }>;
  };
  const group = content.groups.find((entry) => entry.id === row.groupId);
  const mediaIds = (group?.segments ?? []).flatMap(segmentMediaIds);
  return { group, mediaIds };
};

// Lock in the same order as publication. A receipt committed while the
// scheduler waited for the target must win over the exhaustion error.
export const exhaustPublishTarget = Effect.fn("exhaustPublishTarget")(
  function* (
    workspaceId: string,
    targetId: string,
    message: string,
    revisionId?: string
  ) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const parents = yield* sql<{ id: string }>`SELECT p.id FROM posts p
      JOIN post_targets t ON t.post_id = p.id
      WHERE t.id = ${targetId} AND p.workspace_id = ${workspaceId}
        AND p.deleted_at IS NULL AND t.superseded_at IS NULL
      FOR UPDATE OF p`;
        if (!parents[0]) {
          return;
        }
        const row = yield* loadSelectedTarget(
          workspaceId,
          targetId,
          true,
          revisionId
        );
        if (
          !row ||
          row.postId !== parents[0].id ||
          futureDispatch(row) !== undefined
        ) {
          return;
        }
        const { group, mediaIds } = targetMedia(row);
        const saved = savedPublication(row, group?.segments.length ?? 0, true);
        if (saved) {
          yield* finalizeOutcome(row, saved, mediaIds, Number(row.attempts));
        } else if (row.status === "pending" || row.status === "publishing") {
          const handoff = savedHandoff(row, group?.segments.length ?? 0);
          yield* finalizeOutcome(
            row,
            {
              status: "FAILED",
              retryable: false,
              retrySafe: !handoff && row.retrySafe === true,
              message: handoff ?? message,
            },
            [],
            Number(row.attempts)
          );
        }
      })
    );
  }
);

const processProgram = (
  job: DurableJob,
  publishRunner: PublishRunner,
  connectionStore: Layer.Layer<ConnectionStore>,
  telemetry?: WorkerTelemetry
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const entitlements = yield* EntitlementPolicy;
    if (job.payload._tag !== "PublishTarget") {
      throw new Error("Expected publish target");
    }
    const targetId = job.payload.targetId;
    const row = yield* loadSelectedTarget(
      job.workspaceId,
      targetId,
      false,
      job.payload.revisionId
    );
    if (!row) {
      return;
    }
    const due = futureDispatch(row);
    if (due !== undefined) {
      return due;
    }
    const { group, mediaIds } = targetMedia(row);
    const providerState = row.providerState as
      | Record<string, unknown>
      | undefined;
    const savedOutcome = savedPublication(
      row,
      group?.segments.length ?? 0,
      false
    );
    if (savedOutcome) {
      yield* finalizeOutcome(row, savedOutcome, mediaIds, Number(row.attempts));
      return;
    }
    if (row.status === "failed") {
      return;
    }
    if (row.status === "publishing" && !row.leaseExpired) {
      return Date.now() + 15 * 60 * 1000;
    }
    // We have ruled out an active lease. A confirmed upload remains valid
    // even if optional work cannot run or the channel is disconnected.
    const terminalReceipt = () =>
      savedPublication(row, group?.segments.length ?? 0, true);
    // Failures before any provider request are definite unless the outcome of
    // an earlier attempt is unknown.
    const failBeforePublish = (
      messageText: string,
      {
        expectedAttempts = Number(row.attempts),
        acquiredLease = false,
        retrySafe = row.status !== "publishing",
      } = {}
    ) => {
      const receipt = terminalReceipt();
      if (receipt) {
        return finalizeOutcome(row, receipt, mediaIds, expectedAttempts);
      }
      return sql.withTransaction(
        Effect.gen(function* () {
          const parents = yield* sql<{
            selectedRevisionId: string;
          }>`SELECT selected_revision_id
            FROM posts WHERE id = ${row.postId} AND deleted_at IS NULL FOR UPDATE`;
          if (parents[0]?.selectedRevisionId !== row.revisionId) {
            return;
          }
          // Only fail the snapshot already checked above. A checkpoint or
          // result committed while we waited must survive for reconciliation.
          const failed = yield* sql<{
            id: string;
          }>`UPDATE post_targets SET status = 'failed', error = ${messageText}, retry_safe = ${retrySafe} AND provider_state = '{}'::jsonb
            WHERE id = ${targetId} AND revision_id = ${row.revisionId} AND superseded_at IS NULL
              AND provider_state = ${JSON.stringify(providerState ?? {})}::jsonb
              AND attempts = ${expectedAttempts} AND (status = 'pending' OR
                (status = 'publishing' AND (${acquiredLease} OR updated_at < now() - interval '15 minutes'))) RETURNING id`;
          if (!failed[0]) {
            return;
          }
          yield* updatePostStatus(String(row.postId), String(row.revisionId));
        })
      );
    };
    // Approval may explicitly reschedule a missed slot. The destination,
    // content group and provider settings must still match the selected plan.
    // Older producers without a plan rely on the revision and lease checks.
    if (!row.matchesSelection) {
      yield* failBeforePublish(
        "Delivery no longer matches the selected revision. Review the destination and settings before publishing.",
        { retrySafe: false }
      );
      return;
    }
    if (providerState?.executionOutcome) {
      yield* failBeforePublish(
        "Saved publication conflicts with the provider receipt. Verify the provider account before retrying.",
        { retrySafe: false }
      );
      return;
    }
    if (!group) {
      yield* failBeforePublish("Target content group not found");
      return;
    }
    const handoff = savedHandoff(row, group.segments.length);
    if (handoff) {
      yield* failBeforePublish(handoff, { retrySafe: false });
      return;
    }
    if (group.segments.some((segment) => (segment.delayMinutes ?? 0) > 0)) {
      yield* failBeforePublish(
        "Segment delays are not supported by this publisher. Remove the delay before publishing."
      );
      return;
    }
    const settings = providerSettings(String(row.connectionId), row.settings);
    const platform = String(row.platform) as Exclude<
      SocialType,
      "DEFAULT" | "LENS"
    >;
    const sequence = {
      postId: row.postId,
      connectionId: row.connectionId,
      profileId: row.profileId,
      segmentCount: group.segments.length,
      privacy:
        settings?.type === "TIKTOK" ? settings.settings?.privacy : undefined,
      format:
        settings?.type === "TWITTER" ? settings.settings?.format : undefined,
    };
    // Keep original positions for replies and all media IDs for retention.
    const accepted = resumableSegmentCount(platform, providerState, sequence);
    const pending = accepted ? group.segments.slice(accepted) : group.segments;
    const requiredIds = accepted ? pending.flatMap(segmentMediaIds) : mediaIds;
    const mediaRows =
      requiredIds.length === 0
        ? []
        : yield* sql<Record<string, unknown> & FacebookStoryMedia>`
      SELECT id, url, bucket_key, media_type, mime_type, size_bytes, width, height,
             duration_seconds, alt_text, thumbnails FROM media
      WHERE id IN ${sql.in(requiredIds)} AND workspace_id = ${row.workspaceId}
        AND status = 'ready' AND deleted_at IS NULL`;
    const byMedia = new Map(
      mediaRows.map((media) => [String(media.id), media])
    );
    const missingMediaId = requiredIds.find((id) => !byMedia.has(id));
    if (missingMediaId) {
      yield* failBeforePublish(`Media ${missingMediaId} is not ready`);
      return;
    }
    for (const segment of pending) {
      for (const reference of segment.media) {
        const issue = videoCoverIssue(reference, byMedia);
        if (issue) {
          yield* failBeforePublish(issue);
          return;
        }
      }
    }

    if (settings?.type === "FACEBOOK" && settings.settings.shareToStory) {
      const id = group.segments[0]?.media[0]?.id;
      const issue = facebookStoryMediaIssue(id ? byMedia.get(id) : undefined);
      if (issue) {
        yield* failBeforePublish(issue);
        return;
      }
    }
    const publishInput: SocialPublishInputType = {
      postId: String(row.postId),
      socialProviderId: String(row.connectionId),
      content: group.segments.map((segment, index) => ({
        order: index,
        name: `Segment ${index + 1}`,
        text: segment.text,
        title: segment.title,
        tags: segment.tags ?? [],
        media: (index < accepted ? [] : segment.media).map((reference) => {
          const media = byMedia.get(reference.id);
          if (!media) {
            throw new Error("Validated media disappeared");
          }
          const thumbnail = reference.thumbnailMediaId
            ? byMedia.get(reference.thumbnailMediaId)
            : undefined;
          return {
            url: String(media.url),
            bucketUrl: String(media.url),
            bucketKey: String(media.bucketKey),
            mediaType: String(media.mediaType).toUpperCase() as
              | "IMAGE"
              | "VIDEO"
              | "DOCUMENT",
            altText:
              reference.altText ??
              (media.altText === null ? undefined : String(media.altText)),
            thumbnailBucketUrl: videoCoverUrl(
              thumbnail ? String(thumbnail.url) : undefined,
              reference.thumbnailTimestamp,
              media.thumbnails
            ),
            thumbnailBucketKey: thumbnail
              ? String(thumbnail.bucketKey)
              : undefined,
            thumbnailTimestamp: reference.thumbnailTimestamp,
            durationSeconds:
              media.durationSeconds === null
                ? undefined
                : Number(media.durationSeconds),
          };
        }),
      })),
      providerSettings: settings,
    };
    const recoveryTarget = {
      ...sequence,
      googleBusinessAccount: row.googleBusinessAccount,
      topicType:
        settings?.type === "GOOGLE_BUSINESS"
          ? settings.settings?.topicType
          : undefined,
      ...(settings?.type === "PINTEREST"
        ? {
            boardId: settings.settings?.boardId,
            boardSectionId: settings.settings?.boardSectionId || null,
            videoKey:
              publishInput.content[0]?.media[0]?.mediaType === "VIDEO"
                ? publishInput.content[0].media[0].bucketKey
                : undefined,
          }
        : {}),
    };
    let rules: ReturnType<typeof getConnection>["rules"];
    try {
      rules = getConnection(platform).rules;
    } catch {
      yield* failBeforePublish(`Unsupported platform ${platform}`);
      return;
    }
    const thread = threadIssue(platform, publishInput.content.length);
    if (thread) {
      yield* failBeforePublish(thread);
      return;
    }
    if (
      platform === "TWITTER" &&
      settings?.type === "TWITTER" &&
      settings.settings?.format === "article"
    ) {
      const errors = validateTwitterContent(
        settings.settings,
        publishInput.content
      );
      if (errors.length) {
        yield* failBeforePublish(
          `Platform validation failed: ${errors.join("; ")}`
        );
        return;
      }
    } else {
      for (const segment of publishInput.content.slice(accepted)) {
        const validation = rules.validate({
          text: segment.text,
          media: segment.media,
        });
        if (!validation.valid) {
          yield* failBeforePublish(
            `Platform validation failed: ${validation.errors.join("; ")}`
          );
          return;
        }
      }
    }
    const acquired = yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* lockBillingAccount({ workspaceId: String(row.workspaceId) });
        // Billing holds a workspace lock. A concurrent post or target writer
        // needs that workspace for its stats trigger, so never wait for it
        // here. Re-read the entire job after releasing the billing locks.
        const parents = yield* sql<{
          selectedRevisionId: string;
          status: string;
        }>`SELECT selected_revision_id, status
          FROM posts WHERE id = ${row.postId} AND deleted_at IS NULL FOR UPDATE SKIP LOCKED`;
        if (!parents[0]) {
          return "busy" as const;
        }
        if (
          parents[0].selectedRevisionId !== row.revisionId ||
          ["draft", "pending_review", "changes_requested"].includes(
            parents[0].status
          )
        ) {
          return null;
        }
        const targets = yield* sql<{
          status: string;
          leaseExpired: boolean;
          attempts: number;
          sameProgress: boolean;
          sameDelivery: boolean;
        }>`SELECT status, updated_at < now() - interval '15 minutes' AS lease_expired, attempts,
          (connection_id=${row.connectionId} AND group_id=${row.groupId}
            AND settings=${JSON.stringify(row.settings)}::jsonb
            AND date_trunc('milliseconds', scheduled_at) IS NOT DISTINCT FROM ${row.scheduledAt}::timestamptz) AS same_delivery,
          provider_state=${JSON.stringify(providerState ?? {})}::jsonb AS same_progress FROM post_targets
          WHERE id = ${targetId} AND superseded_at IS NULL AND revision_id = ${row.revisionId} FOR UPDATE SKIP LOCKED`;
        const target = targets[0];
        if (!target) {
          return "busy" as const;
        }
        if (
          target.status !== "pending" &&
          !(target.status === "publishing" && target.leaseExpired)
        ) {
          return target?.status === "publishing" ? false : null;
        }
        // Re-read a changed target before claiming it with stale inputs.
        if (!target.sameDelivery) {
          return "busy" as const;
        }
        // The prior attempt may have marked a dispatch since the initial
        // read. Never claim a lease using an older prefix.
        if (!target.sameProgress || target.attempts !== Number(row.attempts)) {
          return false;
        }
        if (
          !(
            (yield* entitlements.isCommunity) ||
            (yield* workspaceSubscriptionActive(String(row.workspaceId)))
          )
        ) {
          if (row.status === "pending") {
            yield* failBeforePublish("The workspace subscription is inactive");
          }
          return null;
        }
        if (
          target.status === "publishing" &&
          !canResumePublish(
            platform,
            providerState,
            "expired-lease",
            recoveryTarget
          )
        ) {
          yield* failBeforePublish(
            "Publication outcome is uncertain. Verify the provider account before retrying to avoid a duplicate.",
            { retrySafe: false }
          );
          return null;
        }
        yield* sql`UPDATE post_targets SET status = 'publishing', attempts = attempts + 1, retry_safe = false WHERE id = ${targetId}`;
        yield* sql`UPDATE posts SET status = 'publishing' WHERE id = ${row.postId}`;
        return target.attempts + 1;
      })
    );
    if (acquired === "busy") {
      return Date.now() + 1000;
    }
    if (acquired === null) {
      return;
    }
    if (acquired === false) {
      return Date.now() + 15 * 60 * 1000;
    }
    const mediaResolution = yield* Effect.tryPromise(() =>
      resolveMediaUrls(publishInput, platform)
    ).pipe(Effect.result);
    if (mediaResolution._tag === "Failure") {
      yield* failBeforePublish(
        platform === "FARCASTER"
          ? "Check that Farcaster images are public and have lasting HTTPS URLs"
          : "Unable to resolve authoritative media URLs",
        {
          expectedAttempts: acquired,
          acquiredLease: true,
        }
      );
      return;
    }
    const activeAttempt = sql`id = ${targetId} AND status = 'publishing' AND attempts = ${acquired}`;
    const authorizedDestination = (
      profileId: string
    ) => sql`AND revision_id = ${row.revisionId} AND superseded_at IS NULL
              AND connection_id = ${row.connectionId} AND post_id = ${row.postId}
              AND EXISTS (
                SELECT 1 FROM posts p JOIN active_connections c ON c.workspace_id = p.workspace_id
                WHERE p.id = post_targets.post_id AND p.workspace_id = ${row.workspaceId}
                  AND p.selected_revision_id = post_targets.revision_id AND p.deleted_at IS NULL
                  AND p.status = 'publishing' AND c.id = post_targets.connection_id
                  AND c.platform = ${row.platform} AND c.profile_id = ${row.profileId}
                  AND c.profile_id = ${profileId}
                  AND (c.platform <> 'LINKEDIN' OR (c.metadata->>'linkedinTargetType') IS NOT DISTINCT FROM ${row.linkedinTargetType}::text)
                  AND (c.platform <> 'GOOGLE_BUSINESS' OR (c.metadata->>'googleBusinessAccount') IS NOT DISTINCT FROM ${row.googleBusinessAccount}::text)
              )`;
    let outcome = yield* Effect.promise(() =>
      publishRunner(
        platform,
        {
          content: publishInput,
          socialProviderId: String(row.connectionId),
          providerState,
          isPublishActive: async (profileId) => {
            const active = await Effect.runPromise(
              sql`SELECT 1 FROM post_targets WHERE ${activeAttempt} ${authorizedDestination(profileId)}`
            );
            return active.length === 1;
          },
          persistProviderState: async (state, guard) => {
            // Check authorization in the same statement as the submission marker.
            // A later disconnect must never discard an accepted provider receipt.
            const authorized = guard
              ? authorizedDestination(guard.beforePublishTo)
              : sql``;
            const updated = await Effect.runPromise(
              sql<{ id: string }>`UPDATE post_targets
                SET provider_state = ${JSON.stringify(state)}::jsonb
                WHERE ${activeAttempt} ${authorized} RETURNING id`
            );
            if (updated.length !== 1) {
              throw new Error("Publish progress lease is no longer active");
            }
          },
        },
        connectionStore
      )
    );
    if (outcome.status === "FAILED" && outcome.retryable) {
      const states = yield* sql<{
        providerState: Record<string, unknown>;
      }>`SELECT provider_state FROM post_targets WHERE id = ${targetId}`;
      if (
        !canResumePublish(
          platform,
          states[0]?.providerState,
          "retryable-error",
          recoveryTarget
        )
      ) {
        outcome = {
          ...outcome,
          retryable: false,
          retrySafe: false,
          message: `${outcome.message} Publication outcome requires reconciliation before retrying.`,
        };
      }
    }
    if (outcome.status === "FAILED" && !outcome.retryable) {
      const receipt = terminalReceipt();
      if (receipt) {
        yield* finalizeOutcome(row, receipt, mediaIds, acquired);
        return;
      }
    }
    if (outcome.status === "CONTINUE") {
      yield* sql`UPDATE post_targets SET status = 'pending' WHERE id = ${targetId}
        AND status = 'publishing' AND attempts = ${acquired}`;
      return outcome.resumeAt;
    }
    // Persist the confirmed result before ancillary work can fail. A restart
    // finalizes this result without sending another provider create request.
    if (outcome.status === "PUBLISHED") {
      const persisted = yield* sql<{ id: string }>`UPDATE post_targets
        SET provider_state = provider_state || ${JSON.stringify({ executionOutcome: outcome })}::jsonb
        WHERE id = ${targetId} AND status = 'publishing' AND attempts = ${acquired} RETURNING id`;
      if (persisted.length !== 1) {
        throw new Error("Publish attempt was superseded");
      }
    }
    yield* finalizeOutcome(row, outcome, mediaIds, acquired);
    // Authoritative publish signal — this is the true status transition (the Durable Object
    // owns execution). Fired AFTER the transaction commits. We only emit for
    // terminal outcomes: a success, or a non-retryable failure — retryable
    // failures will be re-attempted, so counting them would inflate failures.
    if (telemetry) {
      const published = outcome.status === "PUBLISHED";
      const terminalFailure = outcome.status === "FAILED" && !outcome.retryable;
      if (published || terminalFailure) {
        const owners = yield* sql<{ billingOwnerUserId: string | null }>`
          SELECT billing_owner_user_id FROM workspaces WHERE id = ${row.workspaceId}`.pipe(
          Effect.catchCause(() =>
            Effect.succeed([] as { billingOwnerUserId: string | null }[])
          )
        );
        const distinctId = owners[0]?.billingOwnerUserId;
        if (distinctId) {
          yield* Effect.sync(() =>
            telemetry.capture({
              distinctId,
              event: published ? POST_PUBLISHED : POST_PUBLISH_FAILED,
              groups: { workspace: String(row.workspaceId) },
              properties: {
                platform: "worker",
                social_platform: platform,
                post_id: String(row.postId),
                ...(outcome.status === "FAILED"
                  ? { error: outcome.message }
                  : {}),
              },
            })
          );
        }
      }
    }
    if (outcome.status === "FAILED" && outcome.retryable) {
      throw new Error(`Retryable publish failure: ${outcome.message}`);
    }
  });

/** Per-invocation layers keep database sockets within the alarm I/O context. */
export const publishTarget = <E>(
  job: DurableJob,
  layer: Layer.Layer<
    SqlClient.SqlClient | TokenCipher | JobService | EntitlementPolicy,
    E
  >,
  publishRunner: PublishRunner = runPublish,
  telemetry?: WorkerTelemetry
): Promise<number | null> => {
  const store = Layer.effect(ConnectionStore, makePostgresConnectionStore).pipe(
    Layer.provide(layer),
    Layer.orDie
  );
  return Effect.runPromise(
    processProgram(job, publishRunner, store, telemetry).pipe(
      Effect.map((next) => next ?? null),
      Effect.provide(layer)
    )
  );
};
