import { createHash } from "node:crypto";
import { runPublish } from "@delulu/connections/worker";
import {
  AgencyId,
  AutomationId,
  BillingAccountId,
  ConnectionId,
  JobId,
  MediaId,
  MemberId,
  makeId,
  makeTokenCipher,
  PostGroupId,
  PostId,
  PostRevisionId,
  PostTargetId,
  SubscriptionId,
  TokenCipher,
  UserId,
  WorkspaceId,
} from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import {
  DeploymentConfig,
  EntitlementPolicy,
  JobService,
  WorkspaceWebhookConfig,
} from "@delulu/services";
import { PgClient } from "@effect/sql-pg";
import axios from "axios";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exhaustPublishTarget, publishTarget } from "./publish-target";

const followups: unknown[] = [];
const execute = (
  seeded: { jobId: string; targetId: PostTargetId; workspaceId: string },
  runner: typeof runPublish,
  enableWebhooks = false,
  revisionId?: PostRevisionId
) =>
  publishTarget(
    {
      id: seeded.jobId,
      workspaceId: seeded.workspaceId,
      payload: {
        _tag: "PublishTarget",
        targetId: seeded.targetId,
        ...(revisionId ? { revisionId } : {}),
      },
      runAt: Date.now(),
      maxAttempts: 5,
    },
    workerLayer(seeded.workspaceId, enableWebhooks),
    runner
  );

const Pg = PgClient.layer({
  types: makePostgresTypes(),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: false,
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
});

const workerLayer = (workspaceId: string, enableWebhooks: boolean) =>
  Layer.mergeAll(
    Pg,
    Layer.succeed(WorkspaceWebhookConfig, {
      workspaceIds: new Set(enableWebhooks ? [workspaceId] : []),
      token: undefined,
    }),
    EntitlementPolicy.layer.pipe(
      Layer.provide(
        DeploymentConfig.layer({
          mode: "hosted",
          registrationEnabled: true,
          version: "test",
          communityApiRatePerMinute: 120,
        })
      )
    ),
    Layer.succeed(
      TokenCipher,
      TokenCipher.of(makeTokenCipher("integration-key"))
    ),
    Layer.succeed(
      JobService,
      JobService.of({
        enqueue: (input) =>
          Effect.sync(() => {
            followups.push(input);
            return crypto.randomUUID();
          }),
        cancel: () => Effect.void,
      })
    )
  );

const seed = (
  text: string | string[],
  withThumbnail:
    | boolean
    | "story-photo"
    | "feed-photo"
    | "root-video"
    | { thumbnailTimestamp: number } = false,
  pinterest = false,
  agency = false
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const userId = makeId(UserId);
      const workspaceId = makeId(WorkspaceId);
      const memberId = makeId(MemberId);
      const connectionId = makeId(ConnectionId);
      const profileId = crypto.randomUUID();
      const postId = makeId(PostId);
      const targetId = makeId(PostTargetId);
      const jobId = makeId(JobId);
      const groupId = makeId(PostGroupId);
      const mediaId = makeId(MediaId);
      const thumbnailMediaId = makeId(MediaId);
      yield* sql`INSERT INTO users (id, external_id) VALUES (${userId}, ${`worker-${crypto.randomUUID()}`})`;
      const accountId = agency ? makeId(BillingAccountId) : null;
      if (accountId) {
        const agencyId = makeId(AgencyId);
        yield* sql`INSERT INTO agencies(id,name,created_by_user_id) VALUES(${agencyId},'Publishing agency',${userId})`;
        yield* sql`INSERT INTO billing_accounts(id,kind,agency_id) VALUES(${accountId},'agency',${agencyId})`;
        yield* sql`INSERT INTO workspaces(id,name,billing_owner_user_id,billing_account_id,agency_id,is_personal) VALUES(${workspaceId},'Worker',NULL,${accountId},${agencyId},false)`;
      } else {
        yield* sql`INSERT INTO workspaces (id, name, billing_owner_user_id, is_personal) VALUES (${workspaceId}, 'Worker', ${userId}, true)`;
      }
      yield* sql`INSERT INTO workspace_members (id, workspace_id, user_id, role) VALUES (${memberId}, ${workspaceId}, ${userId}, 'owner')`;
      if (accountId) {
        yield* sql`INSERT INTO subscriptions(id,billing_account_id,billing_owner_user_id,plan,status,provider_subscription_id) VALUES(${makeId(SubscriptionId)},${accountId},NULL,'VIBE','active',${crypto.randomUUID()})`;
      } else {
        yield* sql`INSERT INTO subscriptions (id, billing_owner_user_id, plan, status) VALUES (${makeId(SubscriptionId)}, ${userId}, 'VIBE', 'active')`;
      }
      yield* sql`INSERT INTO connections (id, workspace_id, platform, profile_id, access_token) VALUES (${connectionId}, ${workspaceId}, ${pinterest ? "PINTEREST" : "TWITTER"}, ${profileId}, 'unused')`;
      if (withThumbnail) {
        yield* sql`INSERT INTO media (id, workspace_id, bucket_key, url, media_type, mime_type, size_bytes, status)
          VALUES (${mediaId}, ${workspaceId}, 'video.mp4', 'https://example.test/video.mp4', 'video', 'video/mp4', 100, 'ready'),
                 (${thumbnailMediaId}, ${workspaceId}, 'cover.jpg', 'https://example.test/cover.jpg', 'image', 'image/jpeg', 10, 'ready')`;
      }
      if (pinterest && !withThumbnail) {
        yield* sql`INSERT INTO media (id, workspace_id, bucket_key, url, media_type, mime_type, size_bytes, status)
          VALUES (${mediaId}, ${workspaceId}, 'pin.jpg', 'https://example.test/pin.jpg', 'image', 'image/jpeg', 10, 'ready')`;
      }
      const segments = (Array.isArray(text) ? text : [text]).map((text) => ({
        text,
        ...(pinterest ? { title: "Pin title" } : {}),
        media:
          withThumbnail === "story-photo" || withThumbnail === "feed-photo"
            ? [
                {
                  id: thumbnailMediaId,
                  ...(withThumbnail === "feed-photo"
                    ? { altText: "Two blue vases" }
                    : {}),
                },
              ]
            : typeof withThumbnail === "object"
              ? [{ id: mediaId, ...withThumbnail }]
              : withThumbnail
                ? [{ id: mediaId, thumbnailMediaId }]
                : pinterest
                  ? [{ id: mediaId, altText: "A green vase" }]
                  : [],
      }));
      if (withThumbnail === "root-video") {
        for (const reply of segments.slice(1)) {
          reply.media = [];
        }
      }
      yield* sql`INSERT INTO posts (id, workspace_id, status, content, created_by_member_id, source)
    VALUES (${postId}, ${workspaceId}, 'scheduled', ${JSON.stringify({ groups: [{ id: groupId, isDefault: true, segments }] })}::jsonb, ${memberId}, 'api')`;
      yield* sql`INSERT INTO post_targets (id, post_id, connection_id, group_id, settings, status)
      VALUES (${targetId}, ${postId}, ${connectionId}, ${groupId}, ${JSON.stringify(pinterest ? { platform: "PINTEREST", values: { boardId: "222", boardSectionId: "333", destinationLink: "https://shop.example.test/vase" } } : { platform: "TWITTER", values: {} })}::jsonb, 'pending')`;
      return {
        accountId,
        profileId,
        sql,
        connectionId,
        workspaceId,
        jobId,
        targetId,
        postId,
        mediaId,
        thumbnailMediaId,
        groupId,
        memberId,
      };
    }).pipe(Effect.provide(Pg))
  );

const changeDestination = (
  connectionId: string,
  metadata: Record<string, string>
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE connections SET metadata=${JSON.stringify(metadata)}::jsonb WHERE id=${connectionId}`;
    }).pipe(Effect.provide(Pg))
  );

const disconnectDuringUpload = (connectionId: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE connections SET disconnected_at=now() WHERE id=${connectionId}`;
    }).pipe(Effect.provide(Pg))
  );

const seedSpotlight = async () => {
  const seeded = await seed("Spotlight", true);
  const profileId = crypto.randomUUID();

  const token = await Effect.runPromise(
    makeTokenCipher("integration-key").encrypt("test-snap-token")
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE connections SET platform='SNAPCHAT',profile_id=${profileId},access_token=${token.ciphertext},expires_at=now()+interval '1 day' WHERE id=${seeded.connectionId}`;
    }).pipe(Effect.provide(Pg))
  );
  return { seeded, profileId };
};

it("stops a Spotlight upload when the connection is revoked during a video read", async () => {
  const { seeded, profileId } = await seedSpotlight();
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
      yield* sql`INSERT INTO post_targets (id,post_id,connection_id,group_id,settings,status)
      VALUES (${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},
      '{"platform":"SNAPCHAT","values":{"locale":"fr_CA"}}'::jsonb,'pending')`;
    }).pipe(Effect.provide(Pg))
  );
  const mediaId = crypto.randomUUID();
  const path =
    "/us/v1/public_profiles/" +
    profileId +
    "/media/" +
    mediaId +
    "/multipart-upload";
  const ok = { request_status: "SUCCESS" };
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        ...ok,
        public_profile: { id: profileId, display_name: "Test" },
      })
    )
    .mockResolvedValueOnce(
      new Response(null, {
        headers: { "content-type": "video/mp4", "content-length": "100" },
      })
    )
    .mockResolvedValueOnce(
      Response.json({
        ...ok,
        media_id: mediaId,
        add_path: path,
        finalize_path: path,
      })
    )
    .mockImplementationOnce(async () => {
      await disconnectDuringUpload(seeded.connectionId);
      return new Response(new Uint8Array(100), {
        status: 206,
        headers: { "content-range": "bytes 0-99/100" },
      });
    });
  vi.stubGlobal("fetch", request);
  try {
    await execute(seeded, runPublish);
    expect(request).toHaveBeenCalledTimes(4);
    expect(await deliveryState(seeded.targetId)).toMatchObject({
      status: "failed",
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("Durable publish outcomes", () => {
  it.each([
    "ready",
    "renewed",
    "disconnect before submission",
    "disconnect after acceptance",
    "wrong profile",
    "conflicting receipt",
    "attempted",
    "confirmed",
  ] as const)("recovers a Spotlight checkpoint at %s", async (stage) => {
    const blocked = [
      "attempted",
      "wrong profile",
      "conflicting receipt",
    ].includes(stage);
    const renewed = stage === "renewed";
    const { seeded, profileId } = await seedSpotlight();
    const mediaId = crypto.randomUUID();
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify([
          seeded.connectionId,
          seeded.postId,
          "video.mp4",
          renewed ? null : "https://example.test/video.mp4",
          "Spotlight",
          "fr_CA",
        ])
      )
      .digest("hex");
    const checkpoint =
      stage === "conflicting receipt"
        ? {
            stage: "spotlight_published",
            postId: seeded.postId,
            connectionId: seeded.connectionId,
            profileId,
            locale: "fr_CA",
            spotlightId: "original",
            executionOutcome: {
              status: "PUBLISHED",
              result: {
                postId: seeded.postId,
                platformId: seeded.connectionId,
                platformPostId: "conflict",
                platformPostUrl: "https://www.snapchat.com/spotlight/conflict",
                postedAt: new Date(),
              },
            },
          }
        : stage === "attempted"
          ? { snapchatAttempt: { profileId, mediaId } }
          : {
              snapchatReady: {
                profileId:
                  stage === "wrong profile" ? crypto.randomUUID() : profileId,
                mediaId,
                fingerprint,
                finalizedAt: Date.now() - 20 * 60 * 1000,
              },
            };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (renewed) {
          yield* sql`UPDATE media SET url='https://media.delulu.social/video.mp4' WHERE id=${seeded.mediaId}`;
        }
        yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets (id,post_id,connection_id,group_id,settings,status,attempts,retry_safe,updated_at,provider_state)
 VALUES (${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},
 '{"platform":"SNAPCHAT","values":{"locale":"fr_CA"}}'::jsonb,'publishing',1,false,now()-interval '20 minutes',${JSON.stringify(checkpoint)}::jsonb)`;
      }).pipe(Effect.provide(Pg))
    );
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          request_status: "SUCCESS",
          public_profile: { id: profileId, display_name: "Test" },
        })
      )
      .mockResolvedValueOnce(
        Response.json({ request_status: "SUCCESS", spotlight_id: "posted" })
      );
    vi.stubGlobal("fetch", request);
    const runner = vi.fn<typeof runPublish>(async (type, ctx, store) =>
      runPublish(
        type,
        {
          ...ctx,
          persistProviderState: async (state, ...args) => {
            if (
              (stage === "disconnect before submission" &&
                "snapchatAttempt" in state) ||
              (stage === "disconnect after acceptance" &&
                state.stage === "spotlight_published")
            ) {
              await Effect.runPromise(
                Effect.gen(function* () {
                  const sql = yield* SqlClient.SqlClient;
                  yield* sql`UPDATE connections SET disconnected_at=now() WHERE id=${seeded.connectionId}`;
                }).pipe(Effect.provide(Pg))
              );
            }
            await ctx.persistProviderState!(state, ...args);
          },
        },
        store
      )
    );
    try {
      if (renewed) {
        for (const key of [
          "R2_ACCESS_KEY_ID",
          "R2_SECRET_ACCESS_KEY",
          "R2_BUCKET_NAME",
          "R2_ACCOUNT_ID",
        ]) {
          vi.stubEnv(key, "fixture");
        }
      }
      if (stage === "confirmed") {
        await expect(
          execute(seeded, async (type, ctx, store) => {
            const outcome = await runPublish(type, ctx, store);
            expect(outcome.status).toBe("PUBLISHED");
            throw new Error("Stopped after Spotlight acceptance");
          })
        ).rejects.toThrow("Stopped after Spotlight acceptance");
        await Effect.runPromise(
          exhaustPublishTarget(
            seeded.workspaceId,
            seeded.targetId,
            "Attempts exhausted"
          ).pipe(Effect.provide(workerLayer(seeded.workspaceId, false)))
        );
      } else {
        await execute(seeded, runner);
      }
      await execute(seeded, runner);
      const [target] = await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql`SELECT status,retry_safe,platform_post_id,error,provider_state FROM post_targets WHERE id=${seeded.targetId}`;
        }).pipe(Effect.provide(Pg))
      );
      if (stage === "disconnect before submission") {
        expect(request).toHaveBeenCalledTimes(1);
        expect(target).toMatchObject({
          status: "failed",
          platformPostId: null,
          providerState: { snapchatReady: { mediaId } },
        });
        return;
      }
      if (stage === "disconnect after acceptance") {
        expect(target?.providerState).toMatchObject({
          stage: "spotlight_published",
          spotlightId: "posted",
        });
      }
      expect(target).toMatchObject(
        blocked
          ? { status: "failed", retrySafe: false, platformPostId: null }
          : { status: "published", platformPostId: "posted" }
      );
      expect(request).toHaveBeenCalledTimes(blocked ? 0 : 2);
      if (blocked) {
        expect(runner).not.toHaveBeenCalled();
      }
      if (renewed) {
        const video = runner.mock.calls[0]?.[1].content.content[0]?.media[0];
        expect(video?.url).toContain("X-Amz-Signature=");
        expect(video?.bucketUrl).toContain("X-Amz-Signature=");
      }
      if (!blocked) {
        expect(JSON.parse(request.mock.calls[1]?.[1].body)).toEqual({
          media_id: mediaId,
          description: "Spotlight",
          locale: "fr_CA",
        });
      }
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it.each([
    "dispatch",
    "exhaust",
    "future",
  ] as const)("protects the replacement schedule from stale %s", async (scenario) => {
    const seeded = await seed("New selection");
    const revisionId = makeId(PostRevisionId);
    const runner = vi.fn<typeof runPublish>(async () => ({
      status: "FAILED",
      message: "should never run",
      retryable: false,
    }));
    const future = new Date(Date.now() + 3_600_000);
    if (scenario === "future") {
      await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE post_targets SET scheduled_at=${future} WHERE id=${seeded.targetId}`;
        }).pipe(Effect.provide(Pg))
      );
      expect(await execute(seeded, runner)).toBe(future.getTime());
      await Effect.runPromise(
        exhaustPublishTarget(
          seeded.workspaceId,
          seeded.targetId,
          "old alarm"
        ).pipe(Effect.provide(workerLayer(seeded.workspaceId, false)))
      );
    } else if (scenario === "dispatch") {
      await execute(seeded, runner, false, revisionId);
    } else {
      await Effect.runPromise(
        exhaustPublishTarget(
          seeded.workspaceId,
          seeded.targetId,
          "old alarm",
          revisionId
        ).pipe(Effect.provide(workerLayer(seeded.workspaceId, false)))
      );
    }
    expect(runner).not.toHaveBeenCalled();
    const target = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return (yield* sql`SELECT status,attempts,error FROM post_targets WHERE id=${seeded.targetId}`)[0];
      }).pipe(Effect.provide(Pg))
    );
    expect(target).toMatchObject({
      status: "pending",
      attempts: 0,
      error: null,
    });
  });
  it.each([
    "processing",
    "publishing",
    "published",
    "disconnect",
  ] as const)("resumes only safe Instagram states after a crash during %s", async (scenario) => {
    const disconnected = scenario === "disconnect";
    const stage = disconnected ? "processing" : scenario;
    const seeded = await seed("Instagram Reel", true);
    const profileId = crypto.randomUUID();
    const token = await Effect.runPromise(
      makeTokenCipher("integration-key").encrypt("test-instagram-token")
    );
    const identity = {
      postId: seeded.postId,
      profileId,
      connectionId: seeded.connectionId,
    };
    const checkpoint =
      stage === "published"
        ? { ...identity, stage: "instagram_published", mediaId: "published_id" }
        : {
            ...identity,
            stage: "instagram_" + stage,
            containerId: "existing",
            ...(stage === "processing" ? { polls: 1 } : {}),
          };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE connections SET platform='INSTAGRAM',profile_id=${profileId},access_token=${token.ciphertext} WHERE id=${seeded.connectionId}`;
        yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets
        (id,post_id,connection_id,group_id,settings,status,attempts,retry_safe,updated_at,provider_state)
        VALUES (${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},
          '{"platform":"INSTAGRAM","values":{}}'::jsonb,'publishing',1,false,now()-interval '1 hour',${JSON.stringify(checkpoint)}::jsonb)`;
      }).pipe(Effect.provide(Pg))
    );
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValue({ data: { id: "published_id" } });
    const get = vi.spyOn(axios, "get").mockResolvedValue({
      data: { permalink: "https://instagram.test/post" },
    });
    if (stage === "processing") {
      get
        .mockResolvedValueOnce({
          data: { id: "existing", status_code: "IN_PROGRESS" },
        })
        .mockImplementationOnce(async () => {
          if (disconnected) {
            await disconnectDuringUpload(seeded.connectionId);
          }
          return { data: { id: "existing", status_code: "FINISHED" } };
        });
    }
    try {
      const next = await execute(seeded, runPublish);
      if (stage === "processing") {
        expect(next).toBeGreaterThan(0);
        expect(post).not.toHaveBeenCalled();
        await execute(seeded, runPublish);
        if (disconnected) {
          await execute(seeded, runPublish);
          expect(post).not.toHaveBeenCalled();
          const [target] = await Effect.runPromise(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              return yield* sql`SELECT status,provider_state FROM post_targets WHERE id=${seeded.targetId}`;
            }).pipe(Effect.provide(Pg))
          );
          expect(target).toMatchObject({
            status: "failed",
            providerState: {
              stage: "instagram_processing",
              containerId: "existing",
            },
          });
          return;
        }
        expect(
          new URL(post.mock.calls[0][0]).searchParams.get("creation_id")
        ).toBe("existing");
      }
      await execute(seeded, runPublish);
      expect(post).toHaveBeenCalledTimes(stage === "processing" ? 1 : 0);
      const [target] = await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql`SELECT status,retry_safe,platform_post_id,provider_state FROM post_targets WHERE id=${seeded.targetId}`;
        }).pipe(Effect.provide(Pg))
      );
      expect(target).toMatchObject(
        stage === "publishing"
          ? { status: "failed", retrySafe: false, platformPostId: null }
          : {
              status: "published",
              platformPostId: "published_id",
              providerState: {
                stage: "instagram_published",
                mediaId: "published_id",
              },
            }
      );
      expect(JSON.stringify(target)).not.toContain("test-instagram-token");
    } finally {
      post.mockRestore();
      get.mockRestore();
    }
  });

  it.each([
    "matched",
    "disconnect",
    "creating",
    "profile",
    "post",
    "section",
    "video",
    "legacy",
  ])("checks a Pinterest video checkpoint before worker dispatch (%s)", async (scenario) => {
    const blocked = scenario !== "matched" && scenario !== "disconnect";
    const profileId = crypto.randomUUID();
    const seeded = await seed("Pin video", true, true);
    const token = await Effect.runPromise(
      makeTokenCipher("integration-key").encrypt("fixture")
    );
    const checkpoint = {
      pinterestMediaId: "123",
      ...(scenario === "legacy"
        ? {
            pinterestConnectionId: seeded.connectionId,
            pinterestBoardId: "222",
          }
        : {
            pinterestTarget: {
              postId: scenario === "post" ? "another" : seeded.postId,
              connectionId: seeded.connectionId,
              profileId: scenario === "profile" ? "another" : profileId,
              boardId: "222",
              boardSectionId: scenario === "section" ? "333" : null,
              videoKey: scenario === "video" ? "another.mp4" : "video.mp4",
            },
          }),
      pinterestPolls: 1,
      ...(scenario === "creating" ? { pinterestCreating: true } : {}),
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE connections SET profile_id=${profileId},access_token=${token.ciphertext} WHERE id=${seeded.connectionId}`;
        yield* sql`DELETE FROM post_targets WHERE id = ${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets
          (id, post_id, connection_id, group_id, settings, status, attempts, retry_safe, updated_at, provider_state)
          VALUES (${seeded.targetId}, ${seeded.postId}, ${seeded.connectionId}, ${seeded.groupId},
            '{"platform":"PINTEREST","values":{"boardId":"222"}}'::jsonb,
            'publishing', 1, false, now() - interval '1 hour', ${JSON.stringify(checkpoint)}::jsonb)`;
      }).pipe(Effect.provide(Pg))
    );
    const get = vi
      .spyOn(axios, "get")
      .mockResolvedValueOnce({ data: { id: "222" } })
      .mockImplementationOnce(async () => {
        if (scenario === "disconnect") {
          await disconnectDuringUpload(seeded.connectionId);
        }
        return {
          data: { media_id: "123", media_type: "video", status: "succeeded" },
        };
      })
      .mockRejectedValue(new Error("Unexpected Pinterest request"));
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValue({ data: { id: "777", board_id: "222" } });
    const runner = vi.fn(runPublish);
    try {
      await execute(seeded, runner, true);
      if (scenario === "disconnect") {
        expect(get).toHaveBeenCalledTimes(2);
        expect(post).not.toHaveBeenCalled();
        expect(await deliveryState(seeded.targetId)).toMatchObject({
          status: "failed",
          providerState: checkpoint,
        });
        return;
      }
      await execute(seeded, runner, true);
      expect(runner).toHaveBeenCalledTimes(blocked ? 0 : 1);
      expect(get).toHaveBeenCalledTimes(blocked ? 0 : 2);
      expect(post).toHaveBeenCalledTimes(blocked ? 0 : 1);
      if (!blocked) {
        expect(runner.mock.calls[0]?.[1].providerState).toEqual(checkpoint);
        expect(get.mock.calls[1]?.[0]).toBe(
          "https://api.pinterest.com/v5/media/123"
        );
        expect(post.mock.calls[0]?.[0]).toBe(
          "https://api.pinterest.com/v5/pins"
        );
        expect(post.mock.calls[0]?.[1]).toMatchObject({
          media_source: {
            source_type: "video_id",
            media_id: "123",
            cover_image_url: "https://example.test/cover.jpg",
          },
        });
      }
    } finally {
      get.mockRestore();
      post.mockRestore();
    }
    const [target] = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT status, retry_safe, platform_post_id FROM post_targets WHERE id=${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(target).toMatchObject(
      blocked
        ? { status: "failed", retrySafe: false }
        : { status: "published", platformPostId: "777" }
    );
  });

  it("delivers the bound Pinterest destination, title and asset alt text to the provider", async () => {
    const seeded = await seed("Pin description", false, true);
    let calls = 0;
    await execute(seeded, async (platform, context) => {
      calls++;
      expect(platform).toBe("PINTEREST");
      expect(context.content.providerSettings).toEqual({
        socialProviderId: seeded.connectionId,
        type: "PINTEREST",
        settings: {
          boardId: "222",
          boardSectionId: "333",
          destinationLink: "https://shop.example.test/vase",
        },
      });
      expect(context.content.content[0]).toMatchObject({
        title: "Pin title",
        text: "Pin description",
        media: [
          { url: "https://example.test/pin.jpg", altText: "A green vase" },
        ],
      });
      return {
        status: "PUBLISHED",
        result: {
          platformPostId: "444",
          platformPostUrl: "https://www.pinterest.com/pin/444/",
          platformId: seeded.connectionId,
          postId: seeded.postId,
          postedAt: new Date(),
        },
      };
    });
    expect(calls).toBe(1);
  });

  it.each([
    false,
    true,
  ])("resolves pending automation targets without publishing twice (saved outcome: %s)", async (savedOutcome) => {
    const seeded = await seed("pending automation target", true);
    const automationId = makeId(AutomationId);
    const otherPostId = makeId(PostId);
    const triggers = [
      {
        id: "trigger_pending",
        type: "trigger",
        triggerType: "comment",
        targetMode: "specific",
        targetPostIds: ["remote-existing"],
        pendingPostIds: [seeded.postId, otherPostId],
      },
      {
        id: "trigger_other",
        type: "trigger",
        triggerType: "comment",
        targetMode: "specific",
        targetPostIds: ["remote-other"],
        pendingPostIds: [otherPostId],
      },
    ];
    const result = {
      platformPostId: "remote-automation",
      platformPostUrl: "https://example.test/remote-automation",
      platformId: seeded.connectionId,
      postId: seeded.postId,
      postedAt: new Date(),
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE connections SET platform = 'INSTAGRAM' WHERE id = ${seeded.connectionId}`;
        yield* sql`UPDATE post_targets SET settings='{"platform":"INSTAGRAM","values":{}}'::jsonb WHERE id=${seeded.targetId}`;
        yield* sql`INSERT INTO automations
            (id, workspace_id, connection_id, platform, category, triggers)
            VALUES (${automationId}, ${seeded.workspaceId}, ${seeded.connectionId}, 'instagram', 'dm', ${JSON.stringify(triggers)}::jsonb)`;
        if (savedOutcome) {
          yield* sql`UPDATE post_targets SET status = 'publishing',
              provider_state = ${JSON.stringify({ executionOutcome: { status: "PUBLISHED", result } })}::jsonb
              WHERE id = ${seeded.targetId}`;
        }
      }).pipe(Effect.provide(Pg))
    );
    const followupsBefore = followups.length;
    let calls = 0;
    const publisher: typeof runPublish = async () => {
      calls++;
      return { status: "PUBLISHED", result };
    };
    await execute(seeded, publisher);
    await execute(seeded, publisher);
    expect(calls).toBe(savedOutcome ? 0 : 1);

    const state = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const targets = yield* sql<{
          status: string;
          postStatus: string;
          platformPostId: string;
        }>`
            SELECT t.status, p.status AS post_status, t.platform_post_id
            FROM post_targets t JOIN posts p ON p.id = t.post_id WHERE t.id = ${seeded.targetId}`;
        const automations = yield* sql<{ triggers: typeof triggers }>`
            SELECT triggers FROM automations WHERE id = ${automationId}`;
        const index = yield* sql<{ mediaId: string; enabled: boolean }>`
            SELECT media_id, enabled FROM automation_trigger_index WHERE automation_id = ${automationId}`;
        return { target: targets[0], automation: automations[0], index };
      }).pipe(Effect.provide(Pg))
    );
    expect(state.target).toMatchObject({
      status: "published",
      postStatus: "published",
      platformPostId: result.platformPostId,
    });
    expect(state.automation.triggers).toEqual([
      {
        ...triggers[0],
        targetPostIds: ["remote-existing", result.platformPostId],
        pendingPostIds: [otherPostId],
      },
      triggers[1],
    ]);
    expect(state.index).toEqual([
      { mediaId: result.platformPostId, enabled: true },
    ]);
    expect(followups.slice(followupsBefore)).toContainEqual(
      expect.objectContaining({
        workspaceId: seeded.workspaceId,
        payload: expect.objectContaining({
          _tag: "RepairAutomation",
          mediaId: result.platformPostId,
        }),
      })
    );
  });

  it.each([
    0, 2.75,
  ])("keeps a selected Pin frame at %s over a generated preview", async (timestamp) => {
    const seeded = await seed(
      "video pin",
      { thumbnailTimestamp: timestamp },
      true
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE media SET thumbnails='["https://example.test/preview.jpg"]'::jsonb WHERE id=${seeded.mediaId}`;
      }).pipe(Effect.provide(Pg))
    );
    let video: unknown;
    await execute(seeded, async (_platform, context) => {
      video = context.content.content[0]?.media[0];
      return {
        status: "PUBLISHED",
        result: {
          platformPostId: "pin",
          platformPostUrl: "https://example.test/pin",
          platformId: "PINTEREST",
          postId: seeded.postId,
          postedAt: new Date(),
        },
      };
    });
    expect(video).toMatchObject({
      thumbnailTimestamp: timestamp,
      thumbnailBucketUrl: undefined,
    });
  });
  it("blocks an out-of-range cover on a previously scheduled video before dispatch", async () => {
    const seeded = await seed("old pin", { thumbnailTimestamp: 3 }, true);
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE media SET duration_seconds=3 WHERE id=${seeded.mediaId}`;
      }).pipe(Effect.provide(Pg))
    );
    const publish = vi.fn(async () => {
      throw new Error("Unexpected publish");
    });
    await execute(seeded, publish);
    expect(publish).not.toHaveBeenCalled();
    const rows = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT status,error,attempts FROM post_targets WHERE id=${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(rows).toEqual([
      {
        status: "failed",
        error: expect.stringContaining("video frame"),
        attempts: 0,
      },
    ]);
  });

  it("passes a post-specific thumbnail image to the publisher", async () => {
    const seeded = await seed("publish with cover", true);
    let receivedThumbnail: string | undefined;
    await execute(seeded, async (_platform, context) => {
      receivedThumbnail =
        context.content.content[0]?.media[0]?.thumbnailBucketUrl;
      return {
        status: "PUBLISHED",
        result: {
          platformPostId: "remote-cover",
          platformPostUrl: "https://example.test/remote-cover",
          platformId: "TWITTER",
          postId: seeded.postId,
          postedAt: new Date(),
        },
      };
    });

    expect(receivedThumbnail).toBe("https://example.test/cover.jpg");
  });

  it("records success transactionally and ignores duplicate delivery", async () => {
    const seeded = await seed("publish me");
    let calls = 0;
    const publish = async () => {
      calls += 1;
      return {
        status: "PUBLISHED" as const,
        result: {
          platformPostId: "remote-1",
          platformPostUrl: "https://example.test/remote-1",
          platformId: "INSTAGRAM",
          postId: seeded.postId,
          postedAt: new Date(),
        },
      };
    };
    const before = followups.length;
    await execute(seeded, publish, true);
    await execute(seeded, publish, true);
    expect(followups.slice(before)).toMatchObject([
      {
        workspaceId: seeded.workspaceId,
        payload: {
          _tag: "DeliverPostCompletion",
          postId: seeded.postId,
          status: "published",
          published: 1,
          failed: 0,
        },
      },
    ]);
    const state = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          target: string;
          job: string;
          post: string;
        }>`SELECT t.status AS target, p.status AS post
        FROM post_targets t JOIN posts p ON p.id = t.post_id WHERE t.id = ${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(calls).toBe(1);
    expect(state[0]).toMatchObject({
      target: "published",
      post: "published",
    });
  });

  it("rejects a stored Pinterest thread before sending any part", async () => {
    const seeded = await seed(["First", "Second"], false, true);
    await execute(seeded, async () => {
      throw new Error("publisher must not run");
    });
    const state = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT status, error FROM post_targets WHERE id = ${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(state[0]).toMatchObject({
      status: "failed",
      error: "Threads aren't supported. Keep a single post",
    });
  });

  it("records permanent platform validation failures", async () => {
    const seeded = await seed("x".repeat(5000));
    await execute(seeded, async () => {
      throw new Error("publisher must not run");
    });
    const state = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          target: string;
          job: string;
        }>`SELECT t.status AS target FROM post_targets t WHERE t.id = ${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(state[0]).toMatchObject({ target: "failed" });
  });

  it("marks definite provider rejections and pre-send failures retry-safe", async () => {
    const readState = (targetId: string) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{
            status: string;
            retrySafe: boolean;
          }>`SELECT status, retry_safe FROM post_targets WHERE id = ${targetId}`;
        }).pipe(Effect.provide(Pg))
      );
    const rejected = await seed("token expired");
    await execute(rejected, async () => ({
      status: "FAILED",
      message: "Access token expired",
      retryable: false,
      retrySafe: true,
    }));
    expect((await readState(rejected.targetId))[0]).toEqual({
      status: "failed",
      retrySafe: true,
    });
    const invalid = await seed("x".repeat(5000));
    await execute(invalid, async () => {
      throw new Error("publisher must not run");
    });
    expect((await readState(invalid.targetId))[0]).toEqual({
      status: "failed",
      retrySafe: true,
    });
  });

  it.each([
    true,
    false,
  ])("keeps an abandoned publishing lease blocked from manual retry (missing media: %s)", async (missingMedia) => {
    const seeded = await seed("stale lease", missingMedia);
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (missingMedia) {
          yield* sql`UPDATE media SET deleted_at = now() WHERE id = ${seeded.mediaId}`;
        }
        // updated_at is trigger-maintained on UPDATE, so recreate an abandoned lease.
        yield* sql`DELETE FROM post_targets WHERE id = ${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets
          (id, post_id, connection_id, group_id, settings, status, attempts, retry_safe, updated_at)
          VALUES (${seeded.targetId}, ${seeded.postId}, ${seeded.connectionId}, ${seeded.groupId},
            ${JSON.stringify({ platform: "TWITTER", values: {} })}::jsonb, 'publishing', 1, true,
            now() - interval '1 hour')`;
      }).pipe(Effect.provide(Pg))
    );
    await execute(seeded, async () => {
      throw new Error("An uncertain create must not be repeated");
    });
    const state = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          status: string;
          retrySafe: boolean;
        }>`SELECT status, retry_safe FROM post_targets WHERE id = ${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(state[0]).toEqual({ status: "failed", retrySafe: false });
  });

  it.each([
    { status: "REEL", id: "123", resume: true },
    { status: "REEL", id: "", resume: false },
    { status: "INITIATED", id: "publish_existing", resume: true },
    {
      status: "INITIATED",
      id: "wrong-post",
      resume: false,
      bound: { postId: "other" },
    },
    {
      status: "PUBLISH_COMPLETE",
      id: "wrong-grant",
      resume: false,
      bound: { connectionId: "other" },
      publicPostId: "9843",
    },
    {
      status: "PUBLISH_COMPLETE",
      id: "wrong-privacy",
      resume: false,
      bound: { privacy: "PUBLIC_TO_EVERYONE" },
      exhausted: true,
    },
    {
      status: "PUBLISH_COMPLETE",
      id: "wrong-creator",
      resume: false,
      bound: { profileId: "other" },
      exhausted: true,
      publicPostId: "12345",
    },
    {
      status: "PUBLISH_COMPLETE",
      id: "bound-public",
      resume: false,
      bound: {},
      complete: true,
      publicPostId: "12345",
    },
    {
      status: "PUBLISH_COMPLETE",
      id: "saved-other-target",
      resume: false,
      bound: { postId: "other" },
      savedId: "12345",
      publicPostId: "12345",
    },
    {
      status: "PUBLISH_COMPLETE",
      id: "saved-other-id",
      resume: false,
      bound: {},
      savedId: "999",
      publicPostId: "12345",
    },
    {
      status: "PUBLISH_COMPLETE",
      id: "saved-match",
      resume: false,
      complete: true,
      bound: {},
      savedId: "12345",
      publicPostId: "12345",
    },
    {
      status: "PUBLISH_COMPLETE",
      id: "legacy-saved-match",
      resume: false,
      complete: true,
      savedId: "12345",
      publicPostId: "12345",
    },
    {
      status: "FAILED",
      id: "legacy-rejected",
      resume: false,
      savedId: "12345",
    },
    { status: "INITIATED", id: "bound-pending", resume: true, bound: {} },
    {
      status: "PUBLISH_COMPLETE",
      id: "private",
      resume: false,
      complete: true,
    },
    {
      status: "PUBLISH_COMPLETE",
      id: "public",
      resume: false,
      complete: true,
      publicPostId: "7361234567890123456",
      exhausted: true,
    },
    {
      status: "PUBLISH_COMPLETE",
      id: "moderating",
      resume: true,
      awaitingPublicId: true,
    },
    {
      status: "PUBLISH_COMPLETE",
      id: "still-moderating",
      resume: false,
      awaitingPublicId: true,
      exhausted: true,
    },
    { status: "INITIATED", id: "", resume: false },
    { status: "UNKNOWN", id: "publish_existing", resume: false },
    { status: "FAILED", id: "publish_existing", resume: false },
    {
      status: "SEND_TO_USER_INBOX",
      id: "publish_existing",
      resume: false,
      handoff: true,
    },
    {
      status: "SEND_TO_USER_INBOX",
      id: "handoff",
      resume: false,
      bound: {},
      handoff: true,
    },
    {
      status: "SEND_TO_USER_INBOX",
      id: "handoff-exhausted",
      resume: false,
      bound: {},
      exhausted: true,
      handoff: true,
    },
    {
      status: "SEND_TO_USER_INBOX",
      id: "another-creator",
      resume: false,
      bound: { profileId: "other" },
      handoff: false,
    },
    {
      status: "SEND_TO_USER_INBOX",
      id: "conflict",
      resume: false,
      savedId: "12345",
      handoff: false,
    },
  ])("recovers an expired video lease only for a known operation ($status, $id)", async ({
    status,
    id,
    resume,
    complete,
    exhausted,
    publicPostId,
    awaitingPublicId,
    savedId,
    handoff,
    bound,
  }) => {
    const seeded = await seed("recover video", true);
    const profileId = crypto.randomUUID();
    const expectedPlatform = status === "REEL" ? "FACEBOOK" : "TIKTOK";
    const privacy =
      status === "REEL"
        ? "PUBLIC"
        : publicPostId || awaitingPublicId
          ? "PUBLIC_TO_EVERYONE"
          : "SELF_ONLY";
    const checkpoint =
      status === "REEL"
        ? { facebookPageId: "page", facebookReelId: id, facebookPolls: 1 }
        : {
            ...(bound
              ? {
                  tiktokTarget: {
                    profileId,
                    connectionId: seeded.connectionId,
                    postId: seeded.postId,
                    privacy,
                    ...bound,
                  },
                }
              : {}),
            ...(savedId
              ? {
                  executionOutcome: {
                    status: "PUBLISHED",
                    result: {
                      platformPostId: savedId,
                      postId: seeded.postId,
                      platformId: seeded.connectionId,
                      platformPostUrl:
                        "https://www.tiktok.com/@creator/video/" + savedId,
                    },
                  },
                }
              : {}),
            tiktokStatus: status,
            tiktokPublishId: id,
            tiktokPublicPostId: publicPostId,
          };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (handoff && bound) {
          yield* sql`UPDATE media SET deleted_at=now() WHERE id=${seeded.mediaId}`;
        }
        yield* sql`UPDATE connections SET platform = ${expectedPlatform}, username='creator',profile_id=${profileId} WHERE id = ${seeded.connectionId}`;
        yield* sql`DELETE FROM post_targets WHERE id = ${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets
          (id, post_id, connection_id, group_id, settings, status, attempts, retry_safe, updated_at, provider_state)
          VALUES (${seeded.targetId}, ${seeded.postId}, ${seeded.connectionId}, ${seeded.groupId},
            ${JSON.stringify({ platform: expectedPlatform, values: { privacy } })}::jsonb,
            'publishing', 1, ${Boolean(handoff)}, now() - interval '1 hour', ${JSON.stringify(checkpoint)}::jsonb)`;
      }).pipe(Effect.provide(Pg))
    );
    let calls = 0;
    const runner: typeof runPublish = async (platform, context) => {
      calls++;
      expect(platform).toBe(expectedPlatform);
      expect(context.providerState).toEqual(checkpoint);
      return {
        status: "PUBLISHED",
        result: {
          platformPostId: id,
          platformPostUrl: "",
          platformId: seeded.connectionId,
          postId: seeded.postId,
          postedAt: new Date(),
        },
      };
    };
    if (exhausted) {
      await Effect.runPromise(
        exhaustPublishTarget(
          seeded.workspaceId,
          seeded.targetId,
          "Attempts exhausted"
        ).pipe(Effect.provide(workerLayer(seeded.workspaceId, false)))
      );
    } else {
      await execute(seeded, runner);
    }
    await execute(seeded, runner);
    expect(calls).toBe(resume ? 1 : 0);
    const [target] = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT status, attempts, retry_safe, platform_post_id, platform_post_url, error FROM post_targets WHERE id = ${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    if (handoff !== undefined) {
      expect(target?.error).toEqual(
        handoff
          ? expect.stringContaining("Finish or discard it in the TikTok app")
          : expect.not.stringContaining("creator's inbox")
      );
      expect(target?.platformPostId).toBeNull();
    }
    expect(target).toMatchObject(
      complete
        ? {
            status: "published",
            attempts: 1,
            platformPostId: publicPostId ?? id,
            platformPostUrl: publicPostId
              ? `https://www.tiktok.com/@creator/video/${publicPostId}`
              : "",
          }
        : resume
          ? { status: "published", attempts: 2, platformPostId: id }
          : { status: "failed", attempts: 1, retrySafe: false }
    );
  });

  it("retries a failed upload only when its durable checkpoint can resume the same operation", async () => {
    const seeded = await seed("retry upload", true);
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE connections SET platform = 'YOUTUBE' WHERE id = ${seeded.connectionId}`;
      }).pipe(Effect.provide(Pg))
    );
    await expect(
      execute(seeded, async (_platform, context) => {
        await context.persistProviderState?.({
          youtubeUploadUrl: "https://www.googleapis.com/upload/session-1",
        });
        return {
          status: "FAILED",
          message: "upload temporarily unavailable",
          retryable: true,
        };
      })
    ).rejects.toThrow("Retryable publish failure");
    const state = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          status: string;
          retrySafe: boolean;
        }>`SELECT status, retry_safe FROM post_targets WHERE id = ${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(state[0]).toEqual({ status: "pending", retrySafe: true });
  });

  it.each([
    "between",
    "removed-root",
    "removed-reply",
    "in-flight",
    "wrong-owner",
  ])("recovers a Threads reply from a %s checkpoint", async (scenario) => {
    const seeded = await seed(
      [scenario === "removed-root" ? "" : "Root", "Reply"],
      scenario === "removed-root" ? "root-video" : scenario === "removed-reply"
    );
    const profileId = crypto.randomUUID();
    const token = await Effect.runPromise(
      makeTokenCipher("integration-key").encrypt("threads-token")
    );
    const threadTarget = {
      platform: "THREADS",
      profileId: scenario === "wrong-owner" ? "other" : profileId,
      postId: seeded.postId,
      connectionId: seeded.connectionId,
      segmentCount: 2,
    };
    const state = {
      threadTarget,
      publishedSegmentIds: ["101"],
      ...(scenario === "in-flight" ? { creatingSegment: true } : {}),
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE connections SET platform='THREADS',profile_id=${profileId},access_token=${token.ciphertext},cipher_version='v1' WHERE id=${seeded.connectionId}`;
        if (scenario.startsWith("removed-")) {
          yield* sql`UPDATE media SET deleted_at=now() WHERE workspace_id=${seeded.workspaceId}`;
        }
        yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets (id,post_id,connection_id,group_id,settings,status,attempts,retry_safe,updated_at,provider_state)
      VALUES (${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},'{"platform":"THREADS","values":{"replyControl":"everyone"}}'::jsonb,
      'publishing',1,false,now()-interval '1 hour',${JSON.stringify(state)}::jsonb)`;
      }).pipe(Effect.provide(Pg))
    );
    const read = () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return (yield* sql`SELECT status,attempts,provider_state,platform_post_id FROM post_targets WHERE id=${seeded.targetId}`)[0];
        }).pipe(Effect.provide(Pg))
      );
    let atWrite: unknown;
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("Unexpected write"))
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockImplementationOnce(async () => {
        atWrite = (await read()).providerState;
        return { data: { id: "102" } };
      });
    const get = vi
      .spyOn(axios, "get")
      .mockResolvedValueOnce({ data: { status: "FINISHED" } })
      .mockResolvedValueOnce({
        data: {
          id: "101",
          permalink: "https://www.threads.net/@test/post/one",
        },
      });
    try {
      await execute(seeded, runPublish);
      await execute(seeded, runPublish);
      if (scenario === "between" || scenario === "removed-root") {
        expect(await read()).toMatchObject({
          status: "published",
          attempts: 2,
          platformPostId: "101",
          providerState: { threadTarget, publishedSegmentIds: ["101", "102"] },
        });
        expect(post).toHaveBeenCalledTimes(2);
        expect(
          new URL(post.mock.calls[0][0]).searchParams.get("reply_to_id")
        ).toBe("101");
        expect(atWrite).toEqual({ ...state, creatingSegment: true });
      } else {
        expect(await read()).toMatchObject({
          status: "failed",
          attempts: 1,
          platformPostId: null,
        });
        expect(post).not.toHaveBeenCalled();
      }
    } finally {
      post.mockRestore();
      get.mockRestore();
    }
  });

  it.each([
    "fresh",
    "draft",
    "publishing",
    "completed",
    "missing title",
    "tweet",
  ])("applies X Article delivery rules to a long body at %s", async (scenario) => {
    const body = "Long article paragraph. ".repeat(40);
    const seeded = await seed(body);
    const profileId = crypto.randomUUID();
    const draft = {
      articleId: "300",
      articleTarget: {
        profileId,
        postId: seeded.postId,
        connectionId: seeded.connectionId,
      },
    };
    const receipt = { ...draft, articlePostId: "301" };
    const state =
      scenario === "completed"
        ? receipt
        : scenario === "publishing"
          ? { ...draft, publishingArticle: true }
          : scenario === "draft"
            ? draft
            : {};
    const settings = {
      platform: "TWITTER",
      values: {
        replyRestriction: "everyone",
        format: scenario === "tweet" ? "post" : "article",
        articleTitle: scenario === "missing title" ? "" : "Title",
      },
    };
    const interrupted = "articleId" in state;
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE connections SET profile_id=${profileId} WHERE id=${seeded.connectionId}`;
        yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets
        (id,post_id,connection_id,group_id,settings,status,attempts,retry_safe,updated_at,provider_state)
        VALUES (${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},${JSON.stringify(settings)}::jsonb,
          ${interrupted ? "publishing" : "pending"},${interrupted ? 1 : 0},false,now()-interval '1 hour',${JSON.stringify(state)}::jsonb)`;
      }).pipe(Effect.provide(Pg))
    );
    const runner = vi.fn<typeof runPublish>(async (_platform, context) => {
      expect(context.content.content[0].text).toBe(body);
      expect(context.providerState).toEqual(state);
      await context.persistProviderState?.(receipt);
      return {
        status: "PUBLISHED",
        result: {
          platformId: seeded.connectionId,
          postId: seeded.postId,
          postedAt: new Date(),
          platformPostId: "301",
          platformPostUrl: "https://x.com/test/status/301",
        },
      };
    });
    await execute(seeded, runner);
    await execute(seeded, runner);
    const sends = scenario === "fresh" || scenario === "draft";
    expect(runner).toHaveBeenCalledTimes(sends ? 1 : 0);
    const [row] = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT status,error,platform_post_id FROM post_targets WHERE id=${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    const published = sends || scenario === "completed";
    expect(row.status).toBe(published ? "published" : "failed");
    expect(row.platformPostId).toBe(published ? "301" : null);
    if (scenario === "tweet") {
      expect(row.error).toContain("280");
    }
    if (scenario === "missing title") {
      expect(row.error).toContain("title");
    }
    if (scenario === "publishing") {
      expect(row.error).toContain("uncertain");
    }
  });

  it.each([
    "matched",
    "expired root media",
    "foreign post",
    "foreign connection",
    "legacy",
    "in-flight",
    "conflicting outcome",
  ])("checks ownership before reclaiming a Bluesky thread (%s)", async (scenario) => {
    const seeded = await seed(
      ["Root", "Reply"],
      scenario === "expired root media" ? "root-video" : false
    );
    const profileId = "did:web:" + crypto.randomUUID() + ".example.test";
    const root = {
      uri: "at://" + profileId + "/app.bsky.feed.post/root",
      cid: "root-cid",
    };
    const reply = { uri: root.uri + "2", cid: "reply-cid" };
    const blueskyTarget = {
      profileId,
      postId: scenario === "foreign post" ? "other" : seeded.postId,
      connectionId:
        scenario === "foreign connection" ? "other" : seeded.connectionId,
      segmentCount: 2,
    };
    const result = {
      postId: seeded.postId,
      platformId: seeded.connectionId,
      platformPostId: root.uri,
      platformPostUrl: "https://bsky.app/profile/" + profileId + "/post/root",
      postedAt: new Date(),
    };
    const state = {
      ...(scenario === "legacy" ? {} : { blueskyTarget }),
      blueskyReceipts:
        scenario === "conflicting outcome" ? [root, reply] : [root],
      ...(scenario === "in-flight" ? { blueskyCreating: true } : {}),
      ...(scenario === "conflicting outcome"
        ? {
            executionOutcome: {
              status: "PUBLISHED",
              result: { ...result, platformPostId: reply.uri },
            },
          }
        : {}),
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (scenario === "expired root media") {
          yield* sql`UPDATE media SET deleted_at=now() WHERE workspace_id=${seeded.workspaceId}`;
        }
        yield* sql`UPDATE connections SET platform='BLUESKY',profile_id=${profileId} WHERE id=${seeded.connectionId}`;
        yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets(id,post_id,connection_id,group_id,settings,status,attempts,retry_safe,updated_at,provider_state)
 VALUES (${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},'{"platform":"BLUESKY","values":{}}'::jsonb,'publishing',1,false,now()-interval '1 hour',${JSON.stringify(state)}::jsonb)`;
      }).pipe(Effect.provide(Pg))
    );
    const runner = vi.fn<typeof runPublish>(async (_, context) => {
      expect(context.providerState).toEqual(state);
      await context.persistProviderState?.({
        blueskyTarget,
        blueskyReceipts: [root, reply],
      });
      return { status: "PUBLISHED", result };
    });
    await Promise.all([execute(seeded, runner), execute(seeded, runner)]);
    await execute(seeded, runner);
    const [row] = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT status,attempts,platform_post_id,retry_safe FROM post_targets WHERE id=${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    const matched = scenario === "matched" || scenario === "expired root media";
    expect(runner).toHaveBeenCalledTimes(matched ? 1 : 0);
    expect(row).toMatchObject({
      status: matched ? "published" : "failed",
      attempts: matched ? 2 : 1,
      platformPostId: matched ? root.uri : null,
      retrySafe: false,
    });
  });

  const blueskyCase = (
    scenario:
      | "expired"
      | "exhausted"
      | "foreign"
      | "duplicate"
      | "partial"
      | "in-flight"
  ) => {
    const did = `did:web:${crypto.randomUUID()}.example.test`;
    const root = {
      uri: `at://${did}/app.bsky.feed.post/root`,
      cid: "root-cid",
    };
    const author = scenario === "foreign" ? "did:web:other.example.test" : did;
    const reply = {
      uri:
        scenario === "duplicate"
          ? root.uri
          : `at://${author}/app.bsky.feed.post/reply`,
      cid: "reply-cid",
    };
    const state = {
      blueskyReceipts: scenario === "partial" ? [root] : [root, reply],
      ...(scenario === "in-flight" ? { blueskyCreating: true } : {}),
    };
    return {
      platform: "BLUESKY",
      scenario,
      profileId: did,
      state,
      exhausted: scenario !== "expired",
      status:
        scenario === "expired" || scenario === "exhausted"
          ? "published"
          : "failed",
      rootId: root.uri,
      rootUrl: `https://bsky.app/profile/${did}/post/root`,
    };
  };

  const readReceipt = (targetId: string) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT status,attempts,retry_safe,platform_post_id,platform_post_url,provider_state FROM post_targets WHERE id=${targetId}`;
      }).pipe(Effect.provide(Pg))
    );

  it.each([
    blueskyCase("expired"),
    blueskyCase("exhausted"),
    blueskyCase("foreign"),
    blueskyCase("duplicate"),
    blueskyCase("partial"),
    blueskyCase("in-flight"),
    ...[
      { platform: "THREADS", ids: ["101", "102"], status: "published" },
      { platform: "TWITTER", ids: ["101", "102"], status: "published" },
      { platform: "THREADS", ids: ["101"], status: "failed" },
      { platform: "TWITTER", ids: ["101", "101"], status: "failed" },
      {
        platform: "THREADS",
        ids: ["101", "102"],
        status: "publishing",
      },
      { platform: "TWITTER", ids: [], status: "published", article: true },
    ].map(({ platform, ids, status, article }) => ({
      platform,
      scenario: article ? "article" : ids.join(","),
      profileId: crypto.randomUUID(),
      state: article
        ? { articleId: "300", articlePostId: "101" }
        : { publishedSegmentIds: ids },
      status,
      exhausted: article,
      rootId: "101",
      rootUrl: "",
    })),
  ])("reconciles $platform receipts $scenario as $status without sending a create", async ({
    platform,
    scenario,
    state,
    status,
    exhausted,
    profileId,
    rootId,
    rootUrl,
  }) => {
    const settings = {
      platform,
      values: scenario === "article" ? { format: "article" } : {},
    };
    const active = status === "publishing";
    const seeded = await seed(
      settings.values.format === "article" ? "Article" : ["Root", "Reply"]
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE connections SET platform=${settings.platform},profile_id=${profileId} WHERE id=${seeded.connectionId}`;
        yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets
        (id,post_id,connection_id,group_id,settings,status,attempts,retry_safe,updated_at,provider_state)
        VALUES (${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},${JSON.stringify(settings)}::jsonb,
          'publishing',1,false,${new Date(Date.now() - (active || exhausted ? 0 : 3_600_000))},${JSON.stringify(state)}::jsonb)`;
      }).pipe(Effect.provide(Pg))
    );
    const runner = vi
      .fn<typeof runPublish>()
      .mockRejectedValue(new Error("Unexpected redelivery"));
    const before = followups.length;
    if (exhausted) {
      await Effect.runPromise(
        exhaustPublishTarget(
          seeded.workspaceId,
          seeded.targetId,
          "Attempts exhausted"
        ).pipe(Effect.provide(workerLayer(seeded.workspaceId, true)))
      );
    } else if (status === "published") {
      await Promise.all(
        Array.from({ length: 4 }, () => execute(seeded, runner, true))
      );
    } else {
      const resumeAt = await execute(seeded, runner, true);
      if (active) {
        expect(resumeAt).toBeGreaterThan(Date.now());
      }
    }
    await execute(seeded, runner, true);
    expect(runner).not.toHaveBeenCalled();
    const [target] = await readReceipt(seeded.targetId);
    expect(target).toMatchObject({
      status,
      attempts: 1,
      retrySafe: false,
      platformPostId: status === "published" ? rootId : null,
      platformPostUrl: status === "published" ? rootUrl : null,
      providerState: state,
    });
    expect(followups.slice(before)).toHaveLength(active ? 0 : 1);
    if (!active) {
      expect(followups[before]).toMatchObject({
        payload: {
          _tag: "DeliverPostCompletion",
          status,
          postId: seeded.postId,
        },
      });
    }
  });

  it.each([
    { platform: "LINKEDIN", conflict: false },
    { platform: "LINKEDIN", conflict: true },
    { platform: "FARCASTER", conflict: false },
    { platform: "FARCASTER", conflict: true },
  ])("checks saved $platform results against the provider receipt before emitting completion (conflict $conflict)", async ({
    platform,
    conflict,
  }) => {
    const seeded = await seed("Saved publication");
    const linkedIn = platform === "LINKEDIN";
    const profileId = crypto.randomUUID();
    const remoteId = linkedIn ? "urn:li:share:123" : "0x" + "a".repeat(40);
    const values = linkedIn ? { visibility: "PUBLIC" } : { channelId: "dev" };
    const state = {
      postId: seeded.postId,
      connectionId: seeded.connectionId,
      profileId,
      platform,
      remoteId,
      ...values,
      ...(linkedIn ? { organization: false } : {}),
      executionOutcome: {
        status: "PUBLISHED",
        result: {
          postId: seeded.postId,
          platformId: seeded.connectionId,
          platformPostId: conflict ? "wrong" : remoteId,
          platformPostUrl: "",
          postedAt: new Date(),
        },
      },
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE connections SET platform=${platform},profile_id=${profileId} WHERE id=${seeded.connectionId}`;
        yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets(id,post_id,connection_id,group_id,settings,status,attempts,retry_safe,updated_at,provider_state)
        VALUES (${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},${JSON.stringify({ platform, values })}::jsonb,'publishing',1,false,now()-interval '1 hour',${JSON.stringify(state)}::jsonb)`;
      }).pipe(Effect.provide(Pg))
    );
    const runner = vi
      .fn<typeof runPublish>()
      .mockRejectedValue(new Error("Unexpected redelivery"));
    const before = followups.length;
    await execute(seeded, runner, true);
    await execute(seeded, runner, true);
    expect(runner).not.toHaveBeenCalled();
    const status = conflict ? "failed" : "published";
    expect((await readReceipt(seeded.targetId))[0]).toMatchObject({
      status,
      attempts: 1,
      platformPostId: conflict ? null : remoteId,
      retrySafe: false,
    });
    expect(followups.slice(before)).toMatchObject([
      {
        payload: {
          _tag: "DeliverPostCompletion",
          status,
          postId: seeded.postId,
        },
      },
    ]);
  });

  it("preserves partial receipts and blocks redelivery of an uncertain create", async () => {
    const seeded = await seed("partial thread");
    let calls = 0;
    await execute(seeded, async (_platform, context) => {
      calls++;
      await context.persistProviderState?.({
        publishedSegmentIds: ["remote-1"],
      });
      return {
        status: "FAILED",
        message: "response lost for the next segment",
        retryable: true,
      };
    });
    await execute(seeded, async () => {
      calls++;
      throw new Error("An uncertain create must not be repeated");
    });
    const state = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          providerState: unknown;
          status: string;
          retrySafe: boolean;
          error: string;
        }>`SELECT provider_state, status, retry_safe, error
        FROM post_targets WHERE id = ${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(calls).toBe(1);
    expect(state[0]).toMatchObject({
      status: "failed",
      retrySafe: false,
      providerState: { publishedSegmentIds: ["remote-1"] },
    });
    expect(state[0].error).toContain("reconciliation");
  });

  it.each([
    "settings",
    "group",
    "account",
    "rescheduled",
  ] as const)("checks selected delivery before dispatch after a change to %s", async (change) => {
    const seeded = await seed("Approved response");
    const revisionId = makeId(PostRevisionId);
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const plan = [
          {
            connectionId: seeded.connectionId,
            groupId: seeded.groupId,
            settings: {
              platform: "TWITTER",
              values: { replyToTweetId: "123" },
            },
            scheduledAt: "2025-01-01T00:00:00Z",
          },
        ];
        yield* sql`INSERT INTO post_revisions (id, post_id, revision_number, content, target_plan, created_by_member_id)
            SELECT ${revisionId}, id, 2, content, ${JSON.stringify(plan)}::jsonb, created_by_member_id FROM posts WHERE id=${seeded.postId}`;
        yield* sql`UPDATE posts SET selected_revision_id=${revisionId} WHERE id=${seeded.postId}`;
        yield* sql`UPDATE post_targets SET revision_id=${revisionId}, settings=${JSON.stringify(plan[0]!.settings)}::jsonb,
            scheduled_at=now()-interval '1 minute' WHERE id=${seeded.targetId}`;
        if (change === "settings") {
          yield* sql`UPDATE post_targets SET settings=jsonb_set(settings,'{values,replyToTweetId}','"456"') WHERE id=${seeded.targetId}`;
        } else if (change === "group") {
          yield* sql`UPDATE post_targets SET group_id=${makeId(PostGroupId)} WHERE id=${seeded.targetId}`;
        } else if (change === "account") {
          const other = makeId(ConnectionId);
          yield* sql`INSERT INTO connections(id,workspace_id,platform,profile_id,access_token)
              VALUES(${other},${seeded.workspaceId},'TWITTER',${crypto.randomUUID()},'unused')`;
          yield* sql`UPDATE post_targets SET connection_id=${other} WHERE id=${seeded.targetId}`;
        }
      }).pipe(Effect.provide(Pg))
    );
    const runner = vi.fn<typeof runPublish>(async () => ({
      status: "FAILED",
      message: "provider called",
      retryable: false,
    }));
    await execute(seeded, runner, false, revisionId);
    if (change === "rescheduled") {
      expect(runner).toHaveBeenCalledTimes(1);
      return;
    }
    expect(runner).not.toHaveBeenCalled();
    const target = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return (yield* sql`SELECT status,attempts,error,retry_safe FROM post_targets WHERE id=${seeded.targetId}`)[0];
      }).pipe(Effect.provide(Pg))
    );
    expect(target).toMatchObject({
      status: "failed",
      attempts: 0,
      retrySafe: false,
      error: expect.stringContaining("selected revision"),
    });
  });

  it("protects the selected delivery settings during upload", async () => {
    const seeded = await seed("Uploading");
    let checked = false;
    await execute(seeded, async (_platform, context) => {
      const failure = await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql`UPDATE post_targets SET settings=jsonb_set(settings,'{values,replyToTweetId}','"456"') WHERE id=${seeded.targetId}`.pipe(
            Effect.flip
          );
        }).pipe(Effect.provide(Pg))
      );
      expect(failure).toMatchObject({
        reason: {
          cause: { message: "Started publication targets cannot be replaced" },
        },
      });
      expect(await context.isPublishActive?.(seeded.profileId)).toBe(true);
      checked = true;
      return {
        status: "FAILED",
        message: "Fixture finished",
        retryable: false,
      };
    });
    expect(checked).toBe(true);
  });

  it("publishes the selected immutable snapshot when a newer draft exists", async () => {
    const seeded = await seed("Selected caption");
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const revisionId = makeId(PostRevisionId);
        const content = {
          groups: [
            {
              id: seeded.groupId,
              isDefault: true,
              segments: [{ text: "New draft caption", media: [] }],
            },
          ],
        };
        yield* sql`INSERT INTO post_revisions (id, post_id, revision_number, content, target_plan, created_by_member_id)
        VALUES (${revisionId}, ${seeded.postId}, 2, ${JSON.stringify(content)}::jsonb, '[]'::jsonb, ${seeded.memberId})`;
        yield* sql`UPDATE posts SET content = ${JSON.stringify(content)}::jsonb,
        draft_revision_id = ${revisionId}, draft_version = 2 WHERE id = ${seeded.postId}`;
      }).pipe(Effect.provide(Pg))
    );
    let sent = "";
    await execute(seeded, async (_platform, context) => {
      sent = context.content.content[0].text;
      return {
        status: "PUBLISHED",
        result: {
          platformPostId: "remote-selected",
          platformPostUrl: "https://example.test/selected",
          platformId: "TWITTER",
          postId: seeded.postId,
          postedAt: new Date(),
        },
      };
    });
    expect(sent).toBe("Selected caption");
  });

  const waitForBlockedWorker = Effect.fnUntraced(function* (pid: number) {
    const sql = yield* SqlClient.SqlClient;
    for (let index = 0; index < 1000; index++) {
      const waiting = yield* sql<{
        blocked: boolean;
      }>`SELECT EXISTS(SELECT 1 FROM pg_locks waiting JOIN pg_locks held
            ON held.transactionid = waiting.transactionid AND held.locktype = 'transactionid'
            WHERE held.pid = ${pid} AND NOT waiting.granted) AS blocked`;
      if (waiting[0].blocked) {
        return;
      }
    }
    throw new Error("Worker did not wait for the post lock");
  });

  it.each([
    "post",
    "target",
  ])("defers lease acquisition while a %s writer needs the workspace stats lock", async (resource) => {
    const seeded = await seed("Contended");
    const runner = vi
      .fn<typeof runPublish>()
      .mockRejectedValue(new Error("Busy target must not publish"));
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql.withTransaction(
          Effect.gen(function* () {
            if (resource === "post") {
              yield* sql`SELECT id FROM posts WHERE id=${seeded.postId} FOR UPDATE`;
            } else {
              yield* sql`SELECT id FROM post_targets WHERE id=${seeded.targetId} FOR UPDATE`;
            }
            const start = Date.now();
            const resume = yield* Effect.promise(() => execute(seeded, runner));
            expect(resume).toBeGreaterThan(start);
            expect(resume).toBeLessThanOrEqual(Date.now() + 5000);
            yield* sql`UPDATE post_targets SET provider_state='{}'::jsonb WHERE id=${seeded.targetId}`;
          })
        );
        const [row] =
          yield* sql`SELECT attempts,status FROM post_targets WHERE id=${seeded.targetId}`;
        expect(row).toMatchObject({ attempts: 0, status: "pending" });
      }).pipe(Effect.provide(Pg))
    );
    expect(runner).not.toHaveBeenCalled();
  });

  it.each([
    "provider progress",
    "settings",
    "schedule",
  ])("rechecks %s under lock even when attempts have not changed", async (change) => {
    const seeded = await seed(["Root", "Reply"]);
    let running: Promise<number | null> | undefined;
    const runner = vi
      .fn<typeof runPublish>()
      .mockRejectedValue(new Error("Stale checkpoint"));
    const progress =
      change === "provider progress"
        ? { publishedSegmentIds: ["101"], creatingSegment: true }
        : {};
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const [backend] = yield* sql<{
              pid: number;
            }>`UPDATE post_targets SET provider_state=${JSON.stringify(progress)}::jsonb,
                scheduled_at=CASE WHEN ${change === "schedule"} THEN now()+interval '1 hour' ELSE scheduled_at END,
                settings=CASE WHEN ${change === "settings"} THEN jsonb_set(settings,'{values,replyToTweetId}','"123"') ELSE settings END
                WHERE id=${seeded.targetId} RETURNING pg_backend_pid() AS pid`;
            // The uncommitted marker is invisible to preflight. Release the
            // target only once the worker is waiting to acquire it.
            running = execute(seeded, runner);
            yield* waitForBlockedWorker(backend.pid);
          })
        );
      }).pipe(Effect.provide(Pg))
    );
    expect(await running).toBeGreaterThan(0);
    expect(runner).not.toHaveBeenCalled();
    const [row] = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT status,attempts,provider_state FROM post_targets WHERE id=${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(row).toEqual({
      status: "pending",
      attempts: 0,
      providerState: progress,
    });
  });

  it("does not let an old worker preflight fail a replacement revision", async () => {
    const seeded = await seed("Old invalid media", true);
    let running: Promise<number | null> | undefined;
    let calls = 0;
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE media SET deleted_at = now() WHERE id = ${seeded.mediaId}`;
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`SELECT id FROM posts WHERE id = ${seeded.postId} FOR UPDATE`;
            const backend = yield* sql<{
              pid: number;
            }>`SELECT pg_backend_pid() AS pid`;
            running = execute(seeded, async () => {
              calls++;
              throw new Error("Old revision must not publish");
            });
            yield* waitForBlockedWorker(backend[0].pid);
            const revisionId = makeId(PostRevisionId);
            const content = {
              groups: [
                {
                  id: seeded.groupId,
                  isDefault: true,
                  segments: [{ text: "Valid replacement", media: [] }],
                },
              ],
            };
            yield* sql`INSERT INTO post_revisions (id, post_id, revision_number, content, target_plan, created_by_member_id)
          VALUES (${revisionId}, ${seeded.postId}, 2, ${JSON.stringify(content)}::jsonb, '[]'::jsonb, ${seeded.memberId})`;
            yield* sql`UPDATE posts SET content = ${JSON.stringify(content)}::jsonb, selected_revision_id = ${revisionId},
          draft_revision_id = ${revisionId}, draft_version = 2 WHERE id = ${seeded.postId}`;
            yield* sql`UPDATE post_targets SET revision_id = ${revisionId} WHERE id = ${seeded.targetId}`;
          })
        );
      }).pipe(Effect.provide(Pg))
    );
    await running;
    const state = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          status: string;
          error: string | null;
        }>`SELECT status, error FROM post_targets WHERE id = ${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(calls).toBe(0);
    expect(state[0]).toEqual({ status: "pending", error: null });
  });

  it("does not publish a removed target", async () => {
    const seeded = await seed("cancel me");
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM post_targets WHERE id = ${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    let calls = 0;
    await execute(seeded, async () => {
      calls += 1;
      return { status: "FAILED", message: "must not run", retryable: false };
    });
    expect(calls).toBe(0);
  });
  it("finalizes a saved publication after its media disappears", async () => {
    const seeded = await seed("confirmed with deleted media", true);
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE media SET deleted_at = now() WHERE id = ${seeded.mediaId}`;
        yield* sql`UPDATE post_targets SET status = 'publishing', provider_state = ${JSON.stringify(
          {
            executionOutcome: {
              status: "PUBLISHED",
              result: {
                platformPostId: "confirmed",
                platformPostUrl: "https://example.test/confirmed",
                platformId: "TWITTER",
                postId: seeded.postId,
                postedAt: new Date(),
              },
            },
          }
        )}::jsonb WHERE id = ${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    await execute(seeded, async () => {
      throw new Error("must not publish twice");
    });
    const rows = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          status: string;
        }>`SELECT status FROM post_targets WHERE id = ${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(rows[0].status).toBe("published");
  });
  it.each([
    "active",
    "expired",
    "saved",
  ] as const)("derives agency worker admission from its recorded account (%s)", async (state) => {
    const seeded = await seed("Agency publication", false, false, true);
    let calls = 0;
    const outcome = {
      status: "PUBLISHED" as const,
      result: {
        platformPostId: "confirmed",
        platformPostUrl: "https://example.test/confirmed",
        platformId: "TWITTER",
        postId: seeded.postId,
        postedAt: new Date(),
      },
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (state !== "active") {
          yield* sql`UPDATE subscriptions SET status='expired' WHERE billing_account_id=${seeded.accountId}`;
        }
        if (state === "saved") {
          yield* sql`UPDATE post_targets SET status='publishing',provider_state=${JSON.stringify({ executionOutcome: outcome })}::jsonb WHERE id=${seeded.targetId}`;
        }
      }).pipe(Effect.provide(Pg))
    );
    await execute(seeded, async () => {
      calls++;
      return outcome;
    });
    expect(calls).toBe(state === "active" ? 1 : 0);
    const rows = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          status: string;
        }>`SELECT status FROM post_targets WHERE id=${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(rows[0]?.status).toBe(state === "expired" ? "failed" : "published");
  });
});

async function interruptAcceptedPublish(
  seeded: Awaited<ReturnType<typeof seed>>
) {
  const before = followups.length;
  let accepted: Awaited<ReturnType<typeof runPublish>> | undefined;
  const runner = vi.fn<typeof runPublish>(async (type, ctx, store) => {
    accepted = await runPublish(type, ctx, store);
    throw new Error("Interrupted after acceptance");
  });
  const stopped = await execute(seeded, runner, true).catch((cause: unknown) =>
    String(cause)
  );
  await Effect.runPromise(
    exhaustPublishTarget(
      seeded.workspaceId,
      seeded.targetId,
      "Attempts exhausted"
    ).pipe(Effect.provide(workerLayer(seeded.workspaceId, true)))
  );
  await execute(seeded, runner, true);
  const [target] = await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql`SELECT status, platform_post_id, platform_post_url,provider_state FROM post_targets WHERE id=${seeded.targetId}`;
    }).pipe(Effect.provide(Pg))
  );
  return {
    stopped,
    accepted,
    target,
    attempts: runner.mock.calls.length,
    completions: followups.length - before,
  };
}

const deliveryState = (targetId: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return (yield* sql`SELECT status,platform_post_id,provider_state FROM post_targets WHERE id=${targetId}`)[0];
    }).pipe(Effect.provide(Pg))
  );

it.each([
  ["SELF_ONLY", false, false],
  ["PUBLIC_TO_EVERYONE", false, false],
  ["PUBLIC_TO_EVERYONE", false, true],
  ["PUBLIC_TO_EVERYONE", true, false],
] as const)("checks TikTok %s receipt recovery and creator access (disconnect=%s, removed=%s)", async (privacy, disconnected, removed) => {
  const seeded = await seed("TikTok clip", { thumbnailTimestamp: 0 });
  const profileId = crypto.randomUUID();
  const token = await Effect.runPromise(
    makeTokenCipher("integration-key").encrypt("test-tiktok")
  );
  const settings = {
    platform: "TIKTOK",
    values: {
      privacy,
      allowComments: false,
      allowDuet: false,
      allowStitch: false,
      promotionContent: "NONE",
    },
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE connections SET platform='TIKTOK',username='creator',profile_id=${profileId},access_token=${token.ciphertext},cipher_version='v1',expires_at=now()+interval '12 hours' WHERE id=${seeded.connectionId}`;
      if (removed) {
        const checkpoint = {
          tiktokTarget: {
            postId: seeded.postId,
            connectionId: seeded.connectionId,
            profileId,
            privacy,
          },
          tiktokStatus: "INITIATED",
          tiktokPublishId: "operation",
        };
        yield* sql`UPDATE media SET deleted_at=now() WHERE id=${seeded.mediaId}`;
        yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets (id,post_id,connection_id,group_id,settings,status,attempts,retry_safe,updated_at,provider_state)
        VALUES (${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},${JSON.stringify(settings)}::jsonb,
         'publishing',1,false,now()-interval '1 hour',${JSON.stringify(checkpoint)}::jsonb)`;
        return;
      }
      yield* sql`UPDATE post_targets SET settings=${JSON.stringify(settings)}::jsonb WHERE id=${seeded.targetId}`;
    }).pipe(Effect.provide(Pg))
  );
  const creator = vi.fn().mockImplementationOnce(async () => {
    if (disconnected) {
      await disconnectDuringUpload(seeded.connectionId);
    }
    return Response.json({
      data: {
        creator_username: "creator",
        privacy_level_options: [privacy],
        max_video_post_duration_sec: 600,
      },
      error: { code: "ok" },
    });
  });
  vi.stubGlobal("fetch", creator);
  const publicPostId =
    privacy === "SELF_ONLY" ? undefined : "7361234567890123456";
  const post = vi
    .spyOn(axios, "post")
    .mockRejectedValue(new Error("Unexpected TikTok request"))
    .mockResolvedValueOnce({
      data: { data: { publish_id: "operation" }, error: { code: "ok" } },
    })
    .mockResolvedValueOnce({
      data: {
        data: {
          status: "PUBLISH_COMPLETE",
          publicaly_available_post_id: publicPostId ? [publicPostId] : [],
        },
        error: { code: "ok" },
      },
    });
  try {
    if (removed) {
      post
        .mockReset()
        .mockRejectedValue(new Error("Unexpected duplicate TikTok request"))
        .mockResolvedValueOnce({
          data: {
            data: {
              status: "PUBLISH_COMPLETE",
              publicaly_available_post_id: [publicPostId],
            },
            error: { code: "ok" },
          },
        });
      await execute(seeded, runPublish);
      expect(post).toHaveBeenCalledOnce();
      expect(post.mock.calls[0]?.[0]).toContain("/status/fetch/");
      expect(post.mock.calls[0]?.[1]).toEqual({ publish_id: "operation" });
      expect(creator).not.toHaveBeenCalled();
      expect(await deliveryState(seeded.targetId)).toMatchObject({
        status: "published",
        platformPostId: publicPostId,
      });
      return;
    }
    if (disconnected) {
      await execute(seeded, runPublish);
      await execute(seeded, runPublish);
      expect(creator).toHaveBeenCalledOnce();
      expect(post).not.toHaveBeenCalled();
      expect(await deliveryState(seeded.targetId)).toMatchObject({
        status: "failed",
        platformPostId: null,
      });
      return;
    }
    const result = await interruptAcceptedPublish(seeded);
    const platformPostId = publicPostId ?? "operation";
    expect(result).toMatchObject({
      stopped: expect.stringContaining("Interrupted after acceptance"),
      accepted: { status: "PUBLISHED", result: { platformPostId } },
      target: {
        status: "published",
        platformPostId,
        providerState: {
          tiktokTarget: {
            connectionId: seeded.connectionId,
            postId: seeded.postId,
            profileId,
            privacy,
          },
        },
      },
      attempts: 1,
      completions: 1,
    });
    expect(post).toHaveBeenCalledTimes(2);
    expect(creator).toHaveBeenCalledTimes(1);
  } finally {
    post.mockRestore();
    vi.unstubAllGlobals();
  }
});

it.each([
  "LINKEDIN",
  "LINKEDIN_VIDEO",
  "LINKEDIN_CARD",
  "LINKEDIN_POLL",
  "LINKEDIN_MENTIONS",
  "LINKEDIN_RESHARE",
  "LINKEDIN_RESTART",
  "LINKEDIN_MEMBER_RESTART",
  "FARCASTER",
  "LINKEDIN_DISCONNECT",
  "LINKEDIN_KIND_CHANGE",
  "FARCASTER_DISCONNECT",
])("checks authorization and recovery for %s", async (scenario) => {
  const mentions =
    scenario === "LINKEDIN_MENTIONS"
      ? [
          { start: 0, name: "Jane", urn: "urn:li:person:Jane123" },
          { start: 5, name: "Acme", urn: "urn:li:organization:42" },
        ]
      : undefined;
  const member = scenario === "LINKEDIN_MEMBER_RESTART";
  const visibility = member ? "LOGGED_IN" : "PUBLIC";
  const revoked =
    scenario.endsWith("_DISCONNECT") || scenario === "LINKEDIN_KIND_CHANGE";
  const restart =
    (revoked && scenario.startsWith("LINKEDIN")) ||
    member ||
    scenario === "LINKEDIN_RESTART";
  const withCover = restart || scenario === "LINKEDIN_VIDEO";
  const card =
    scenario === "LINKEDIN_CARD"
      ? {
          uri: "https://example.test/release",
          title: "Release notes",
          description: "Details",
        }
      : undefined;
  const poll =
    scenario === "LINKEDIN_POLL"
      ? {
          question: "Which day?",
          options: ["Monday", "Tuesday"],
          duration: "THREE_DAYS",
        }
      : undefined;
  const reshareOf =
    scenario === "LINKEDIN_RESHARE"
      ? "urn:li:share:6957408550713184256"
      : undefined;
  const platform = scenario.startsWith("FARCASTER") ? "FARCASTER" : "LINKEDIN";
  const linkedIn = platform === "LINKEDIN";
  const seeded = await seed(
    mentions
      ? "Jane Acme #News"
      : linkedIn
        ? "Confirmed #Release #123"
        : "Confirmed",
    withCover
  );
  const fid =
    Number.parseInt(crypto.randomUUID().replaceAll("-", "").slice(0, 12), 16) +
    1;
  const signerUuid = crypto.randomUUID();
  const profileId = member
    ? "urn:li:person:" + fid
    : linkedIn
      ? "urn:li:organization:" + fid
      : String(fid);
  const credential = linkedIn
    ? "private-credential"
    : JSON.stringify({
        signerUuid,
        apiKey: "private-credential",
      });
  const token = await Effect.runPromise(
    makeTokenCipher("integration-key").encrypt(credential)
  );
  const settings = {
    platform,
    values: linkedIn
      ? {
          visibility,
          disableResharing: withCover,
          ...(card ? { card } : {}),
          ...(poll ? { poll } : {}),
          ...(reshareOf ? { reshareOf } : {}),
          ...(mentions ? { mentions } : {}),
        }
      : { channelId: "dev" },
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE connections SET platform=${platform},profile_id=${profileId},access_token=${token.ciphertext},cipher_version='v1',metadata=${JSON.stringify(linkedIn ? { linkedinTargetType: member ? "member" : "organization" } : {})}::jsonb WHERE id=${seeded.connectionId}`;
      yield* sql`UPDATE post_targets SET settings=${JSON.stringify(settings)}::jsonb WHERE id=${seeded.targetId}`;
    }).pipe(Effect.provide(Pg))
  );
  const hash = "0x" + "a".repeat(40);
  const urn = "urn:li:ugcPost:68447855235931240";
  const request = vi
    .fn()
    .mockImplementationOnce(async () => {
      if (revoked) {
        await disconnectDuringUpload(seeded.connectionId);
      }
      return Response.json({
        signer_uuid: signerUuid,
        status: "approved",
        fid,
      });
    })
    .mockResolvedValueOnce(
      Response.json({ success: true, cast: { hash, author: { fid } } })
    );
  vi.stubGlobal("fetch", request);
  const post = vi.spyOn(axios, "post").mockResolvedValue({
    status: 201,
    headers: { "x-restli-id": urn },
    data: { author: profileId },
  });
  const video = "urn:li:video:abc123";
  const storage = "https://www.linkedin.com/dms-uploads/abc123/";
  const status = vi.spyOn(axios, "get");
  if (withCover && !restart) {
    const size = 80 * 1024;
    const videoSource = () =>
      new Response(new Uint8Array(size), {
        headers: {
          "content-length": String(size),
          "content-type": "video/mp4",
        },
      });
    const imageSource = () =>
      new Response("image", {
        headers: { "content-length": "5", "content-type": "image/jpeg" },
      });
    request
      .mockReset()
      .mockResolvedValueOnce(videoSource())
      .mockResolvedValueOnce(imageSource())
      .mockResolvedValueOnce(videoSource())
      .mockResolvedValueOnce(new Response(null, { headers: { etag: "first" } }))
      .mockResolvedValueOnce(imageSource())
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    post
      .mockResolvedValueOnce({
        data: {
          value: {
            video,
            uploadToken: "",
            thumbnailUploadUrl: storage + "cover",
            uploadInstructions: [
              {
                firstByte: 0,
                lastByte: size - 1,
                uploadUrl: storage + "video",
              },
            ],
          },
        },
      })
      .mockResolvedValueOnce({ data: {} });
  }
  if (withCover) {
    status.mockImplementation(async () => {
      if (scenario === "LINKEDIN_KIND_CHANGE") {
        await changeDestination(seeded.connectionId, {
          linkedinTargetType: "member",
        });
      } else if (revoked) {
        await disconnectDuringUpload(seeded.connectionId);
      }
      return { data: { id: video, owner: profileId, status: "AVAILABLE" } };
    });
  }
  try {
    if (restart) {
      const checkpoint = {
        stage: "linkedin_processing",
        video,
        videoKey: "video.mp4",
        coverKey: "cover.jpg",
        disableResharing: true,
        postId: seeded.postId,
        connectionId: seeded.connectionId,
        profileId,
        organization: !member,
        visibility,
      };
      await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
          yield* sql`INSERT INTO post_targets
          (id,post_id,connection_id,group_id,settings,status,attempts,retry_safe,updated_at,provider_state)
          VALUES (${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},${JSON.stringify(settings)}::jsonb,
            'publishing',1,false,now()-interval '1 hour',${JSON.stringify(checkpoint)}::jsonb)`;
        }).pipe(Effect.provide(Pg))
      );
    }
    if (revoked) {
      await execute(seeded, runPublish, true);
      expect(linkedIn ? status : request).toHaveBeenCalledOnce();
      expect(post).not.toHaveBeenCalled();
      const state = await deliveryState(seeded.targetId);
      expect(state).toMatchObject({ status: "failed", platformPostId: null });
      if (linkedIn) {
        expect(state?.providerState).toMatchObject({
          stage: "linkedin_processing",
        });
      }
      return;
    }
    const result = await interruptAcceptedPublish(seeded);
    const platformPostId = linkedIn ? urn : hash;
    const platformPostUrl = linkedIn
      ? "https://www.linkedin.com/feed/update/" + urn
      : "https://farcaster.xyz/~/conversations/" + hash;
    expect(result).toMatchObject({
      stopped: expect.stringContaining("Interrupted after acceptance"),
      accepted: { status: "PUBLISHED", result: { platformPostId } },
      target: { status: "published", platformPostId, platformPostUrl },
      attempts: 1,
      completions: 1,
    });
    expect(JSON.stringify(result.target)).not.toContain("private-credential");
    if (card) {
      expect(post.mock.calls[0]?.[1]).toHaveProperty("content", {
        article: {
          source: card.uri,
          title: card.title,
          description: card.description,
        },
      });
    }
    if (reshareOf) {
      expect(post.mock.calls[0]?.[1]).toHaveProperty("reshareContext", {
        parent: reshareOf,
      });
      expect(post.mock.calls[0]?.[1]).not.toHaveProperty("content");
    }
    if (poll) {
      expect(post.mock.calls[0]?.[1]).toMatchObject({
        author: profileId,
        content: {
          poll: {
            question: "Which day?",
            options: [{ text: "Monday" }, { text: "Tuesday" }],
            settings: { duration: "THREE_DAYS" },
          },
        },
      });
    }
    if (linkedIn) {
      expect(post.mock.calls.at(-1)?.[1]).toMatchObject({
        visibility,
        commentary: mentions
          ? "@[Jane](urn:li:person:Jane123) @[Acme](urn:li:organization:42) {hashtag|\\#|News}"
          : "Confirmed {hashtag|\\#|Release} \\#123",
      });
    }
    if (withCover) {
      expect(post.mock.calls.at(-1)?.[1]).toMatchObject({
        isReshareDisabledByAuthor: true,
      });
    }
    if (restart) {
      expect(request).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledTimes(1);
      expect(post).toHaveBeenCalledTimes(1);
      expect(post.mock.calls[0]?.[1]).toMatchObject({
        author: profileId,
        content: { media: { id: video } },
      });
    } else if (withCover) {
      expect(post).toHaveBeenCalledTimes(3);
      expect(post.mock.calls[0]?.[1]).toMatchObject({
        initializeUploadRequest: { owner: profileId, uploadThumbnail: true },
      });
      expect(post.mock.calls[2]?.[1]).toMatchObject({
        author: profileId,
        content: { media: { id: video } },
      });
      expect(request.mock.calls.map(([url]) => url)).toEqual([
        "https://example.test/video.mp4",
        "https://example.test/cover.jpg",
        "https://example.test/video.mp4",
        storage + "video",
        "https://example.test/cover.jpg",
        storage + "cover",
      ]);
      expect(status).toHaveBeenCalledTimes(1);
    } else {
      expect(post).toHaveBeenCalledTimes(linkedIn ? 1 : 0);
      expect(request).toHaveBeenCalledTimes(linkedIn ? 0 : 2);
    }
  } finally {
    status.mockRestore();
    post.mockRestore();
    vi.unstubAllGlobals();
  }
});

describe("Google Business Profile through the publish pipeline", () => {
  const ACCESS = "ya29.integration-access";
  const offer = {
    platform: "GOOGLE_BUSINESS",
    values: {
      topicType: "OFFER",
      languageCode: "en",
      eventTitle: "10% off pastries",
      eventStart: "2027-03-01T08:00",
      eventEnd: "2027-03-31T18:00",
      offerCouponCode: "SAVE10",
      offerRedeemUrl: "https://bakery.example.test/redeem",
      offerTerms: "One per customer.",
    },
  };
  const seedLocation = async (settings: unknown = offer) => {
    // The Pinterest seed provides one ready image; re-point it at a location.
    const seeded = await seed("Fresh pastries all month", false, true);
    const cipher = makeTokenCipher("integration-key");
    const access = await Effect.runPromise(cipher.encrypt(ACCESS));
    const location = `locations/${crypto.randomUUID().replaceAll("-", "")}`;
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE connections SET platform = 'GOOGLE_BUSINESS', profile_id = ${location},
          access_token = ${access.ciphertext}, cipher_version = 'v1',
          expires_at = now() + interval '1 day',
          metadata = ${JSON.stringify({ googleBusinessAccount: "accounts/987" })}::jsonb
          WHERE id = ${seeded.connectionId}`;
        yield* sql`UPDATE post_targets SET settings = ${JSON.stringify(settings)}::jsonb
          WHERE id = ${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    return { ...seeded, location };
  };
  const readTarget = (targetId: string) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{
          status: string;
          retrySafe: boolean;
          platformPostId: string | null;
          error: string | null;
        }>`SELECT status, retry_safe, platform_post_id, error FROM post_targets WHERE id = ${targetId}`;
        return rows[0];
      }).pipe(Effect.provide(Pg))
    );
  afterEach(() => vi.unstubAllGlobals());

  it("stops when the manager account changes before dispatch", async () => {
    const seeded = await seedLocation();
    const fetcher = vi.fn().mockRejectedValue(new Error("Unexpected request"));
    vi.stubGlobal("fetch", fetcher);
    await execute(seeded, async (type, ctx, store) => {
      await changeDestination(seeded.connectionId, {
        googleBusinessAccount: "accounts/321",
      });
      return runPublish(type, ctx, store);
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await readTarget(seeded.targetId)).toMatchObject({
      status: "failed",
      platformPostId: null,
    });
  });

  it("publishes a scheduled offer with photo to the selected location", async () => {
    const seeded = await seedLocation();
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        name: `accounts/987/${seeded.location}/localPosts/555`,
        searchUrl: "https://local.google.com/place?lpsid=555",
        state: "LIVE",
      })
    );
    vi.stubGlobal("fetch", fetcher);
    await execute(seeded, runPublish);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `https://mybusiness.googleapis.com/v4/accounts/987/${seeded.location}/localPosts`
    );
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${ACCESS}`
    );
    expect(JSON.parse(String(init.body))).toEqual({
      topicType: "OFFER",
      languageCode: "en",
      summary: "Fresh pastries all month",
      event: {
        title: "10% off pastries",
        schedule: {
          startDate: { year: 2027, month: 3, day: 1 },
          startTime: { hours: 8, minutes: 0 },
          endDate: { year: 2027, month: 3, day: 31 },
          endTime: { hours: 18, minutes: 0 },
        },
      },
      offer: {
        couponCode: "SAVE10",
        redeemOnlineUrl: "https://bakery.example.test/redeem",
        termsConditions: "One per customer.",
      },
      media: [
        { mediaFormat: "PHOTO", sourceUrl: "https://example.test/pin.jpg" },
      ],
    });
    expect(await readTarget(seeded.targetId)).toMatchObject({
      status: "published",
      platformPostId: `accounts/987/${seeded.location}/localPosts/555`,
    });
  });

  it("recovers a live offer after acceptance without a second create", async () => {
    const seeded = await seedLocation();
    const name = `accounts/987/${seeded.location}/localPosts/555`;
    const searchUrl = "https://local.google.com/place?lpsid=555";
    const request = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ name, state: "LIVE", searchUrl }));
    vi.stubGlobal("fetch", request);
    const result = await interruptAcceptedPublish(seeded);
    expect(result).toMatchObject({
      stopped: expect.stringContaining("Interrupted after acceptance"),
      accepted: { status: "PUBLISHED", result: { platformPostId: name } },
      target: {
        status: "published",
        platformPostId: name,
        platformPostUrl: searchUrl,
      },
      attempts: 1,
      completions: 1,
    });
    expect(JSON.stringify(result.target)).not.toContain(ACCESS);
    expect(request).toHaveBeenCalledOnce();
  });

  it("recovers processing offers across worker invocations using only the saved post", async () => {
    const seeded = await seedLocation();
    const name = `accounts/987/${seeded.location}/localPosts/555`;
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ name, state: "PROCESSING" }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ name, state: "LIVE" }));
    vi.stubGlobal("fetch", fetcher);
    for (let attempt = 0; attempt < 2; attempt++) {
      const next = await execute(seeded, runPublish);
      expect(next).toBeGreaterThan(Date.now());
      expect(await readTarget(seeded.targetId)).toMatchObject({
        status: "pending",
        platformPostId: null,
        retrySafe: false,
      });
    }
    await execute(seeded, runPublish);
    await execute(seeded, runPublish);
    expect(await readTarget(seeded.targetId)).toMatchObject({
      status: "published",
      platformPostId: name,
    });
    const root = `https://mybusiness.googleapis.com/v4/accounts/987/${seeded.location}/localPosts`;
    expect(fetcher.mock.calls.map(([url, init]) => [url, init.method])).toEqual(
      [
        [root, "POST"],
        [root + "/555", "GET"],
        [root + "/555", "GET"],
      ]
    );
  });

  it.each([
    "legacy",
    "matched",
    "wrong post",
    "wrong topic",
    "wrong connection",
  ])("checks a %s processing receipt after a worker crash", async (scenario) => {
    const seeded = await seedLocation();
    const name = `accounts/987/${seeded.location}/localPosts/555`;
    const state = {
      googleBusinessPost: name,
      googleBusinessPolls: 1,
      ...(scenario === "legacy"
        ? {}
        : {
            googleBusinessTarget: {
              postId: scenario === "wrong post" ? "another" : seeded.postId,
              connectionId:
                scenario === "wrong connection"
                  ? "another"
                  : seeded.connectionId,
              topicType: scenario === "wrong topic" ? "STANDARD" : "OFFER",
            },
          }),
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM post_targets WHERE id = ${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets
          (id, post_id, connection_id, group_id, settings, status, attempts, retry_safe, updated_at, provider_state)
          VALUES (${seeded.targetId}, ${seeded.postId}, ${seeded.connectionId}, ${seeded.groupId},
            ${JSON.stringify(offer)}::jsonb, 'publishing', 1, false, now() - interval '1 hour', ${JSON.stringify(state)}::jsonb)`;
      }).pipe(Effect.provide(Pg))
    );
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ name, state: "LIVE" }));
    vi.stubGlobal("fetch", fetcher);
    const runner = vi.fn(runPublish);
    await execute(seeded, runner);
    await execute(seeded, runner);
    if (scenario.startsWith("wrong")) {
      expect(runner).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
      expect(await readTarget(seeded.targetId)).toMatchObject({
        status: "failed",
        retrySafe: false,
        platformPostId: null,
      });
      return;
    }
    expect(runner).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith(
      `https://mybusiness.googleapis.com/v4/${name}`,
      expect.objectContaining({ method: "GET" })
    );
    expect(await readTarget(seeded.targetId)).toMatchObject({
      status: "published",
      platformPostId: name,
    });
  });

  it("records a definite provider rejection as retry-safe", async () => {
    const seeded = await seedLocation();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { error: { code: 400, message: "Offer dates are invalid" } },
            { status: 400 }
          )
        )
    );
    await execute(seeded, runPublish);
    const target = await readTarget(seeded.targetId);
    expect(target).toMatchObject({ status: "failed", retrySafe: true });
    expect(target?.error).toContain("Offer dates are invalid");
    expect(target?.error).not.toContain(ACCESS);
  });

  it("blocks automatic and manual retry after an uncertain create", async () => {
    const seeded = await seedLocation();
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response("upstream reset", { status: 502 }));
    vi.stubGlobal("fetch", fetcher);
    await execute(seeded, runPublish);
    await execute(seeded, runPublish);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(await readTarget(seeded.targetId)).toMatchObject({
      status: "failed",
      retrySafe: false,
    });
  });

  it("fails an incomplete event before contacting the provider", async () => {
    const seeded = await seedLocation({
      platform: "GOOGLE_BUSINESS",
      values: { topicType: "EVENT", eventTitle: "Open day" },
    });
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await execute(seeded, runPublish);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await readTarget(seeded.targetId)).toMatchObject({
      status: "failed",
      retrySafe: true,
    });
  });
});

it.each([
  ["photo", "never"],
  ["feed", "never"],
  ["story", "never"],
  ["reel", "never"],
  ["feed", "upload"],
  ["story", "upload"],
  ["reel", "upload"],
  ["reel", "source"],
] as const)("checks Facebook %s authorization and receipt recovery (disconnect=%s)", async (kind, disconnectAt) => {
  const disconnected = disconnectAt !== "never";
  const isStory = kind === "story";
  const reel = kind === "reel";
  const seeded = await seed(
    isStory ? "" : "Post",
    isStory
      ? "story-photo"
      : kind === "photo" || (disconnected && !reel)
        ? "feed-photo"
        : reel
  );
  const profileId = String(
    Number.parseInt(crypto.randomUUID().slice(0, 8), 16) + 1
  );
  const token = await Effect.runPromise(
    makeTokenCipher("integration-key").encrypt("page-secret")
  );
  const settings = {
    platform: "FACEBOOK",
    values: { privacy: "PUBLIC", shareToStory: isStory },
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE connections SET platform='FACEBOOK',profile_id=${profileId},access_token=${token.ciphertext},cipher_version='v1' WHERE id=${seeded.connectionId}`;
      yield* sql`UPDATE post_targets SET settings=${JSON.stringify(settings)}::jsonb WHERE id=${seeded.targetId}`;
    }).pipe(Effect.provide(Pg))
  );
  const platformPostId = reel ? "123" : profileId + "_456";
  const post = vi.spyOn(axios, "post");
  const get = vi.spyOn(axios, "get");
  if (reel) {
    post
      .mockResolvedValueOnce({
        data: {
          video_id: "123",
          upload_url: "https://rupload.facebook.com/video-upload/v23.0/123",
        },
      })
      .mockResolvedValueOnce({ data: { success: true } });
    get.mockResolvedValueOnce({
      data: {
        id: "123",
        status: {
          video_status: "ready",
          publishing_phase: { publish_status: "published" },
        },
      },
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(async () => {
          if (disconnectAt === "source") {
            await disconnectDuringUpload(seeded.connectionId);
          }
          return new Response("video", { headers: { "content-length": "5" } });
        })
        .mockImplementationOnce(async () => {
          if (disconnectAt === "upload") {
            await disconnectDuringUpload(seeded.connectionId);
          }
          return Response.json({ success: true });
        })
    );
  } else if (disconnected) {
    post
      .mockImplementationOnce(async () => {
        await disconnectDuringUpload(seeded.connectionId);
        return { data: { id: "777" } };
      })
      .mockRejectedValue(new Error("Unexpected public write"));
  } else if (isStory) {
    post.mockResolvedValueOnce({ data: { id: "777" } }).mockResolvedValueOnce({
      data: { success: true, post_id: platformPostId },
    });
    get.mockRejectedValueOnce(new Error("Link unavailable"));
  } else {
    if (kind === "photo") {
      post.mockResolvedValueOnce({ data: { id: "777" } });
    }
    post.mockResolvedValueOnce({ data: { id: platformPostId } });
    get.mockRejectedValueOnce(new Error("Link unavailable"));
  }
  try {
    if (disconnected) {
      await execute(seeded, runPublish);
      await execute(seeded, runPublish);
      expect(post).toHaveBeenCalledTimes(1);
      expect(post.mock.calls[0]?.[0]).toContain(
        reel ? "/video_reels" : "/photos"
      );
      if (reel) {
        expect(fetch).toHaveBeenCalledTimes(disconnectAt === "source" ? 1 : 2);
      }
      expect(get).not.toHaveBeenCalled();
      const [target] = await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql`SELECT status,provider_state,platform_post_id FROM post_targets WHERE id=${seeded.targetId}`;
        }).pipe(Effect.provide(Pg))
      );
      expect(target).toMatchObject({ status: "failed", platformPostId: null });
      expect(target?.providerState).toEqual({});
      return;
    }
    const result = await interruptAcceptedPublish(seeded);
    expect(result).toMatchObject({
      stopped: expect.stringContaining("Interrupted after acceptance"),
      accepted: { status: "PUBLISHED", result: { platformPostId } },
      target: {
        status: "published",
        platformPostId,
        providerState: {
          platform: "FACEBOOK",
          postId: seeded.postId,
          connectionId: seeded.connectionId,
          profileId,
          remoteId: platformPostId,
          kind: reel ? "reel" : isStory ? "story" : "feed",
        },
        platformPostUrl: reel
          ? "https://www.facebook.com/" + profileId + "/videos/123"
          : "",
      },
      attempts: 1,
      completions: 1,
    });
    expect(JSON.stringify(result.target)).not.toContain("page-secret");
    if (kind === "photo") {
      expect(post.mock.calls[0]?.[1]).toMatchObject({
        url: "https://example.test/cover.jpg",
        alt_text_custom: "Two blue vases",
        published: false,
      });
      expect(post.mock.calls[1]?.[1]).toMatchObject({
        attached_media: [{ media_fbid: "777" }],
      });
    }
    expect(post).toHaveBeenCalledTimes(kind === "feed" ? 1 : 2);
    expect(get).toHaveBeenCalledOnce();
  } finally {
    post.mockRestore();
    get.mockRestore();
    vi.unstubAllGlobals();
  }
});

it.each([
  false,
  true,
])("never repeats a Facebook Story after a lost receipt (asset removed: %s)", async (removed) => {
  const seeded = await seed("", "story-photo");
  const profileId = crypto.randomUUID();
  const token = await Effect.runPromise(
    makeTokenCipher("integration-key").encrypt("test-story-token")
  );
  const read = () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return (yield* sql`SELECT status,retry_safe,platform_post_id,provider_state FROM post_targets WHERE id=${seeded.targetId}`)[0];
      }).pipe(Effect.provide(Pg))
    );
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE connections SET platform='FACEBOOK',profile_id=${profileId},access_token=${token.ciphertext} WHERE id=${seeded.connectionId}`;
      yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
      yield* sql`INSERT INTO post_targets(id,post_id,connection_id,group_id,settings,status)
 VALUES(${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},'{"platform":"FACEBOOK","values":{"privacy":"PUBLIC","shareToStory":true}}'::jsonb,'pending')`;
    }).pipe(Effect.provide(Pg))
  );
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({ data: { id: "999" } })
    .mockRejectedValueOnce(new Error("lost receipt"));
  const get = vi
    .spyOn(axios, "get")
    .mockResolvedValueOnce({ data: { data: [] } })
    .mockResolvedValueOnce({
      data: {
        data: [
          {
            media_id: "999",
            post_id: "777",
            media_type: "photo",
            status: "PUBLISHED",
          },
        ],
      },
    });
  try {
    expect(await execute(seeded, runPublish)).toBeGreaterThan(0);
    const pending = await read();
    expect(pending).toMatchObject({
      providerState: {
        facebookStoryMediaId: "999",
        facebookStoryType: "photo",
        facebookPageId: profileId,
      },
    });
    expect(JSON.stringify(pending)).not.toContain("test-story-token");
    if (removed) {
      await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE media SET deleted_at=now() WHERE id=${seeded.thumbnailMediaId}`;
        }).pipe(Effect.provide(Pg))
      );
      await execute(seeded, runPublish);
      expect(await read()).toMatchObject({
        status: "failed",
        retrySafe: false,
      });
      expect(post).toHaveBeenCalledTimes(2);
      return;
    }
    expect(await execute(seeded, runPublish)).toBeGreaterThan(0);
    await execute(seeded, runPublish);
    await execute(seeded, runPublish);
    expect(await read()).toMatchObject({
      platformPostId: "777",
      status: "published",
    });
    expect(
      post.mock.calls.map(([url]) => new URL(url).pathname.split("/").at(-1))
    ).toEqual(["photos", "photo_stories"]);
    expect(get).toHaveBeenCalledTimes(2);
  } finally {
    post.mockRestore();
    get.mockRestore();
  }
});

it.each([
  "connected",
  "disconnect",
  "profile change",
  "reply disconnect",
] as const)("publishes only authorized Threads segments with stored audience and first-post options (%s)", async (scenario) => {
  const single = scenario === "disconnect" || scenario === "profile change";
  const seeded = await seed(single ? "First" : ["First", "Next"]);
  const access = await Effect.runPromise(
    makeTokenCipher("integration-key").encrypt("test-threads-token")
  );
  const settings = {
    platform: "THREADS",
    values: {
      replyControl: "followers",
      topicTag: "Film",
      previewLink: "https://example.test/schedule",
    },
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE connections SET platform='THREADS',access_token=${access.ciphertext},cipher_version='v1',expires_at=now()+interval '1 day' WHERE id=${seeded.connectionId}`;
      yield* sql`UPDATE post_targets SET settings=${JSON.stringify(settings)}::jsonb WHERE id=${seeded.targetId}`;
    }).pipe(Effect.provide(Pg))
  );
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({ data: { id: "container1" } })
    .mockResolvedValueOnce({ data: { id: "101" } })
    .mockResolvedValueOnce({ data: { id: "container2" } })
    .mockResolvedValueOnce({ data: { id: "102" } })
    .mockRejectedValue(new Error("unexpected post"));
  const finish = async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (scenario === "profile change") {
          yield* sql`UPDATE connections SET profile_id=${crypto.randomUUID()} WHERE id=${seeded.connectionId}`;
        } else if (scenario !== "connected") {
          yield* sql`UPDATE connections SET disconnected_at=now() WHERE id=${seeded.connectionId}`;
        }
      }).pipe(Effect.provide(Pg))
    );
    return { data: { status: "FINISHED" } };
  };
  const get = vi
    .spyOn(axios, "get")
    .mockImplementationOnce(
      single ? finish : async () => ({ data: { status: "FINISHED" } })
    )
    .mockImplementationOnce(finish)
    .mockResolvedValueOnce({
      data: { permalink: "https://www.threads.com/@example/post/first" },
    })
    .mockRejectedValue(new Error("unexpected get"));
  try {
    await execute(seeded, runPublish);
    await execute(seeded, runPublish);
    if (scenario !== "connected") {
      expect(post).toHaveBeenCalledTimes(single ? 1 : 3);
      const [target] = await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql`SELECT status,provider_state,platform_post_id FROM post_targets WHERE id=${seeded.targetId}`;
        }).pipe(Effect.provide(Pg))
      );
      expect(target).toMatchObject({ status: "failed", platformPostId: null });
      if (single) {
        expect(target?.providerState).toEqual({});
      } else {
        expect(target?.providerState).toMatchObject({
          publishedSegmentIds: ["101"],
        });
        expect(target?.providerState).not.toHaveProperty("creatingSegment");
      }
      return;
    }
    expect(post).toHaveBeenCalledTimes(4);
    const root = new URL(String(post.mock.calls[0]?.[0])).searchParams;
    const next = new URL(String(post.mock.calls[2]?.[0])).searchParams;
    expect(root.get("reply_control")).toBe("followers_only");
    expect(root.get("topic_tag")).toBe("Film");
    expect(root.get("link_attachment")).toBe(settings.values.previewLink);
    expect(next.get("reply_control")).toBe("followers_only");
    expect(next.get("reply_to_id")).toBe("101");
    expect(next.has("topic_tag")).toBe(false);
    expect(next.has("link_attachment")).toBe(false);
  } finally {
    post.mockRestore();
    get.mockRestore();
  }
});

it.each([
  { scenario: "finished", published: true },
  { scenario: "matching result", published: true },
  { scenario: "conflicting result", published: false },
  { scenario: "exhausted", published: true },
  { scenario: "missing media", published: true },
  { scenario: "pending thumbnail", published: true, resume: true },
  { scenario: "disconnected", published: true, resume: true },
  { scenario: "pending retry exhausted", published: true },
  { scenario: "wrong channel", published: false },
  { scenario: "wrong connection", published: false },
  { scenario: "wrong post", published: false },
  { scenario: "legacy", published: false },
  { scenario: "session only", published: false },
])("reconciles a YouTube video receipt with $scenario", async ({
  scenario,
  published,
  resume,
}) => {
  const seeded = await seed("YouTube description", true);
  const channelId = crypto.randomUUID();
  const state = {
    ...(scenario === "legacy"
      ? {}
      : {
          youtubeBinding: {
            channelId: scenario === "wrong channel" ? "other" : channelId,
            postId: scenario === "wrong post" ? "other" : seeded.postId,
            connectionId:
              scenario === "wrong connection" ? "other" : seeded.connectionId,
          },
        }),
    ...(scenario === "session only"
      ? { youtubeUploadUrl: "https://www.googleapis.com/upload/session" }
      : { youtubeVideoId: "video_123" }),
    ...(scenario === "finished" ? { youtubeThumbnailComplete: true } : {}),
    ...(scenario.endsWith(" result")
      ? {
          youtubeThumbnailComplete: true,
          executionOutcome: {
            status: "PUBLISHED",
            result: {
              postId: seeded.postId,
              platformId: seeded.connectionId,
              platformPostId:
                scenario === "matching result" ? "video_123" : "another",
              platformPostUrl: "https://example.test/invalid",
              postedAt: new Date(),
            },
          },
        }
      : {}),
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE connections SET platform='YOUTUBE', profile_id=${channelId} WHERE id=${seeded.connectionId}`;
      yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
      yield* sql`INSERT INTO post_targets
        (id, post_id, connection_id, group_id, settings, status, attempts, retry_safe, updated_at, provider_state)
        VALUES (${seeded.targetId}, ${seeded.postId}, ${seeded.connectionId}, ${seeded.groupId},
          '{"platform":"YOUTUBE","values":{"privacy":"PRIVATE"}}'::jsonb,
          ${scenario === "pending retry exhausted" ? "pending" : "publishing"}, 1, false, now() - interval '1 hour', ${JSON.stringify(state)}::jsonb)`;
      if (scenario === "missing media") {
        yield* sql`UPDATE media SET deleted_at=now() WHERE id=${seeded.thumbnailMediaId}`;
      }
    }).pipe(Effect.provide(Pg))
  );
  const runner = vi.fn<typeof runPublish>(async (_platform, context) => {
    expect(context.providerState).toEqual(state);
    expect(context.content.content[0].media[0].thumbnailBucketUrl).toBeTruthy();
    if (scenario === "disconnected") {
      return {
        status: "FAILED",
        message: "Disconnected channel",
        retryable: false,
      };
    }
    return {
      status: "PUBLISHED",
      result: {
        platformPostId: "video_123",
        platformPostUrl: "https://www.youtube.com/watch?v=video_123",
        platformId: seeded.connectionId,
        postId: seeded.postId,
        postedAt: new Date(),
      },
    };
  });
  const before = followups.length;
  if (
    scenario === "finished" ||
    scenario.endsWith(" result") ||
    scenario === "missing media" ||
    resume
  ) {
    await execute(seeded, runner, true);
  } else {
    await Effect.runPromise(
      exhaustPublishTarget(
        seeded.workspaceId,
        seeded.targetId,
        "Attempts exhausted"
      ).pipe(Effect.provide(workerLayer(seeded.workspaceId, true)))
    );
  }
  await execute(seeded, runner, true);
  expect(runner).toHaveBeenCalledTimes(resume ? 1 : 0);
  const [target] = await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql`SELECT status,attempts,platform_post_id,platform_post_url FROM post_targets WHERE id=${seeded.targetId}`;
    }).pipe(Effect.provide(Pg))
  );
  expect(target).toMatchObject({
    status: published ? "published" : "failed",
    attempts: resume ? 2 : 1,
    platformPostId: published ? "video_123" : null,
    platformPostUrl: published
      ? "https://www.youtube.com/watch?v=video_123"
      : null,
  });
  expect(followups.slice(before)).toHaveLength(1);
});

it.each([
  "lost response",
  "before session",
  "before chunk",
  "before thumbnail",
])("keeps YouTube delivery on the selected channel (%s)", async (scenario) => {
  const seeded = await seed("YouTube description", true);
  const channelId = crypto.randomUUID();
  const cipher = makeTokenCipher("integration-key");
  const access = await Effect.runPromise(cipher.encrypt("access"));
  const refresh = await Effect.runPromise(cipher.encrypt("refresh"));
  const settings = {
    platform: "YOUTUBE",
    values: {
      category: { id: "27", regionCode: "US" },
      privacy: "PRIVATE",
      madeForKids: true,
      containsSyntheticMedia: true,
      hasPaidProductPlacement: true,
    },
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE connections SET platform='YOUTUBE', profile_id=${channelId},
        access_token=${access.ciphertext}, refresh_token=${refresh.ciphertext},
        cipher_version='v1', expires_at=now()+interval '1 day' WHERE id=${seeded.connectionId}`;
      yield* sql`UPDATE post_targets SET settings=${JSON.stringify(settings)}::jsonb WHERE id=${seeded.targetId}`;
    }).pipe(Effect.provide(Pg))
  );
  const session = "https://www.googleapis.com/upload/session";
  const media = (body: string) =>
    new Response(body, {
      status: 206,
      headers: { "content-range": `bytes 0-${body.length - 1}/5` },
    });
  const token = () => Response.json({ access_token: "fresh" });
  const channel = () => Response.json({ items: [{ id: channelId }] });
  const readSource = async (stage: string, bytes: string) => {
    if (stage === scenario) {
      await disconnectDuringUpload(seeded.connectionId);
    }
    return media(bytes);
  };
  const requests = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(token())
    .mockResolvedValueOnce(channel())
    .mockResolvedValueOnce(
      Response.json({
        items: [
          { id: "27", snippet: { title: "Education", assignable: true } },
        ],
      })
    )
    .mockImplementationOnce(() => readSource("before session", "v"))
    .mockResolvedValueOnce(
      new Response(null, { headers: { location: session } })
    )
    .mockResolvedValueOnce(new Response(null, { status: 308 }))
    .mockImplementationOnce(() => readSource("before chunk", "video"))
    .mockImplementationOnce(async () => {
      if (scenario === "lost response") {
        throw new Error("lost final response");
      }
      return Response.json({ id: "confirmed", snippet: { channelId } });
    });
  if (scenario === "before thumbnail") {
    requests
      .mockResolvedValueOnce(media("t"))
      .mockImplementationOnce(() => readSource("before thumbnail", "thumb"))
      .mockRejectedValue(new Error("Unexpected thumbnail write"));
  } else {
    requests
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(channel())
      .mockResolvedValueOnce(
        Response.json({ id: "confirmed", snippet: { channelId } })
      )
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockRejectedValue(new Error("unexpected request"));
  }
  try {
    if (scenario !== "lost response") {
      await execute(seeded, runPublish);
      await execute(seeded, runPublish);
      const confirmed = scenario === "before thumbnail";
      expect(requests).toHaveBeenCalledTimes(
        confirmed ? 10 : scenario === "before session" ? 4 : 7
      );
      expect(await deliveryState(seeded.targetId)).toMatchObject({
        status: confirmed ? "published" : "failed",
        platformPostId: confirmed ? "confirmed" : null,
      });
      return;
    }
    await expect(execute(seeded, runPublish)).rejects.toThrow(
      "Retryable publish failure"
    );
    await execute(seeded, runPublish);
    await execute(seeded, runPublish);
    const [target] = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT status, attempts, platform_post_id FROM post_targets WHERE id=${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(target).toMatchObject({
      status: "published",
      attempts: 2,
      platformPostId: "confirmed",
    });
    const calls = requests.mock.calls;
    expect(calls).toHaveLength(12);
    expect(new URL(String(calls[2]?.[0])).searchParams.get("regionCode")).toBe(
      "US"
    );
    expect(JSON.parse(String(calls[4]?.[1]?.body))).toMatchObject({
      paidProductPlacementDetails: { hasPaidProductPlacement: true },
      snippet: { categoryId: "27", description: "YouTube description" },
      status: {
        privacyStatus: "private",
        selfDeclaredMadeForKids: true,
        containsSyntheticMedia: true,
      },
    });
    expect(calls[7]?.[0]).toBe(session);
    expect(calls[10]?.[0]).toBe(session);
    expect(new Headers(calls[10]?.[1]?.headers).get("content-range")).toBe(
      "bytes */5"
    );
  } finally {
    requests.mockRestore();
  }
});

it("hands the pinned Bluesky reply and external root to the worker once", async () => {
  const seeded = await seed("A reply");
  const post = {
    uri: "at://did:plc:u5cwb2mwiv2bfq53cjufe6yn/app.bsky.feed.post/parent",
    cid: "bafyreig2fjxi3rptqdgylg7e5hmjl6mcke7rn2b6cugzlqq3i4zu6rq52q",
  };
  const values = {
    card: {
      uri: "https://example.test",
      title: "Test",
      description: "Summary",
    },
    languages: ["hi"],
    reference: {
      kind: "reply",
      post,
      root: { ...post, uri: post.uri.replace("parent", "root") },
    },
  };
  const writer = `did:web:${crypto.randomUUID()}.example`;
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE connections SET platform='BLUESKY', profile_id=${writer} WHERE id=${seeded.connectionId}`;
      yield* sql`UPDATE post_targets SET settings=${JSON.stringify({ platform: "BLUESKY", values })}::jsonb WHERE id=${seeded.targetId}`;
    }).pipe(Effect.provide(Pg))
  );
  let deliveries = 0;
  const publish: typeof runPublish = async (platform, ctx) => {
    deliveries++;
    expect(platform).toBe("BLUESKY");
    expect(ctx.content.providerSettings).toEqual({
      type: "BLUESKY",
      socialProviderId: seeded.connectionId,
      settings: values,
    });
    return {
      status: "PUBLISHED",
      result: {
        platformPostId: `at://${writer}/app.bsky.feed.post/answer`,
        platformPostUrl: `https://bsky.app/profile/${writer}/post/answer`,
        platformId: seeded.connectionId,
        postId: seeded.postId,
        postedAt: new Date(),
      },
    };
  };
  await execute(seeded, publish);
  await execute(seeded, publish);
  expect(deliveries).toBe(1);
});

it.each([
  "PINTEREST",
  "PIN_DISCONNECT",
  "INSTAGRAM",
] as const)("checks %s authorization and receipt recovery", async (scenario) => {
  const disconnected = scenario === "PIN_DISCONNECT";
  const platform = disconnected ? "PINTEREST" : scenario;
  const pinterest = platform === "PINTEREST";
  const seeded = await seed("Confirmed", !pinterest, pinterest);
  const profileId = crypto.randomUUID();
  const token = await Effect.runPromise(
    makeTokenCipher("integration-key").encrypt("access")
  );
  const platformPostId = pinterest ? "444" : "ig_123";
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE connections SET platform=${platform},profile_id=${profileId},access_token=${token.ciphertext} WHERE id=${seeded.connectionId}`;
      if (!pinterest) {
        yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
        yield* sql`INSERT INTO post_targets(id,post_id,connection_id,group_id,settings,status)
VALUES(${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},'{"platform":"INSTAGRAM","values":{}}'::jsonb,'pending')`;
      }
    }).pipe(Effect.provide(Pg))
  );
  const get = vi.spyOn(axios, "get").mockResolvedValue({ data: { id: "222" } });
  const sections = vi
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => {
      if (disconnected) {
        await disconnectDuringUpload(seeded.connectionId);
      }
      return Response.json({
        items: [{ id: "333", name: "Home" }],
        bookmark: null,
      });
    })
    .mockRejectedValue(new Error("Unexpected section lookup"));
  const post = vi.spyOn(axios, "post").mockResolvedValue({
    data: { id: platformPostId, board_id: "222", board_section_id: "333" },
  });
  const before = followups.length;
  const runner = vi.fn<typeof runPublish>(async (type, context, store) => {
    if (pinterest) {
      const outcome = await runPublish(type, context, store);
      expect(outcome.status).toBe("PUBLISHED");
    } else {
      await context.persistProviderState?.({
        stage: "instagram_published",
        postId: seeded.postId,
        connectionId: seeded.connectionId,
        profileId,
        mediaId: platformPostId,
      });
    }
    throw new Error("Interrupted after receipt");
  });
  try {
    if (disconnected) {
      await execute(seeded, runPublish, true);
      expect(sections).toHaveBeenCalledOnce();
      expect(post).not.toHaveBeenCalled();
      expect(await deliveryState(seeded.targetId)).toMatchObject({
        status: "failed",
        platformPostId: null,
      });
      return;
    }
    await expect(execute(seeded, runner, true)).rejects.toThrow(
      "Interrupted after receipt"
    );
    await Effect.runPromise(
      exhaustPublishTarget(
        seeded.workspaceId,
        seeded.targetId,
        "Attempts exhausted"
      ).pipe(Effect.provide(workerLayer(seeded.workspaceId, true)))
    );
    await execute(seeded, runner, true);
    const [row] = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT status,attempts,platform_post_id,platform_post_url FROM post_targets WHERE id=${seeded.targetId}`;
      }).pipe(Effect.provide(Pg))
    );
    expect(row).toMatchObject({
      status: "published",
      attempts: 1,
      platformPostId,
      platformPostUrl: pinterest ? "https://www.pinterest.com/pin/444/" : "",
    });
    expect(runner).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledTimes(pinterest ? 1 : 0);
    expect(sections).toHaveBeenCalledTimes(pinterest ? 1 : 0);
    expect(followups.slice(before)).toHaveLength(1);
  } finally {
    sections.mockRestore();
    get.mockRestore();
    post.mockRestore();
  }
});

it("stops an X image upload after disconnect during the source read", async () => {
  const seeded = await seed("Cover", "story-photo");
  const token = await Effect.runPromise(
    makeTokenCipher("integration-key").encrypt("test-x-token")
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE post_targets SET settings='{"platform":"TWITTER","values":{"replyRestriction":"verified"}}'::jsonb WHERE id=${seeded.targetId}`;
      yield* sql`UPDATE connections SET username='writer',access_token=${token.ciphertext},cipher_version='v1' WHERE id=${seeded.connectionId}`;
    }).pipe(Effect.provide(Pg))
  );
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const range = request.headers.get("range");
      requests.push(request.method + " " + request.url + " " + range);
      if (
        request.method !== "GET" ||
        request.url !== "https://example.test/cover.jpg"
      ) {
        throw new Error("Unexpected X request");
      }
      if (range === "bytes=0-4") {
        await disconnectDuringUpload(seeded.connectionId);
      }
      return new Response(range === "bytes=0-0" ? "i" : "image", {
        status: 206,
        headers: {
          "content-type": "image/jpeg",
          "content-range":
            range === "bytes=0-0" ? "bytes 0-0/5" : "bytes 0-4/5",
        },
      });
    }
  );
  try {
    await execute(seeded, runPublish);
    await execute(seeded, runPublish);
    expect(requests).toEqual([
      "GET https://example.test/cover.jpg bytes=0-0",
      "GET https://example.test/cover.jpg bytes=0-4",
    ]);
    expect(await deliveryState(seeded.targetId)).toMatchObject({
      status: "failed",
      platformPostId: null,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  "new poll",
  "saved poll",
  "expired root media",
])("preserves the original X thread and sends each reply once (%s)", async (scenario) => {
  const resume = scenario !== "new poll";
  const expired = scenario === "expired root media";
  const seeded = await seed(
    [expired ? "" : "Where?", "Thanks"],
    expired ? "root-video" : false
  );
  const profileId = crypto.randomUUID();
  const token = await Effect.runPromise(
    makeTokenCipher("integration-key").encrypt("test-x-token")
  );
  const settings = {
    platform: "TWITTER",
    values: {
      replyRestriction: "verified",
      poll: expired
        ? undefined
        : { options: ["Forest", "Sea"], durationMinutes: 60 },
    },
  };
  const checkpoint = {
    threadTarget: {
      platform: "TWITTER",
      profileId,
      postId: seeded.postId,
      connectionId: seeded.connectionId,
      segmentCount: 2,
    },
    publishedSegmentIds: ["101"],
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      if (expired) {
        yield* sql`UPDATE media SET deleted_at=now() WHERE workspace_id=${seeded.workspaceId}`;
      }
      yield* sql`UPDATE connections SET platform='TWITTER',profile_id=${profileId},username='writer',access_token=${token.ciphertext},cipher_version='v1' WHERE id=${seeded.connectionId}`;
      yield* sql`DELETE FROM post_targets WHERE id=${seeded.targetId}`;
      yield* sql`INSERT INTO post_targets (id,post_id,connection_id,group_id,settings,status,attempts,retry_safe,updated_at,provider_state)
 VALUES (${seeded.targetId},${seeded.postId},${seeded.connectionId},${seeded.groupId},${JSON.stringify(settings)}::jsonb,
 ${resume ? "publishing" : "pending"},${resume ? 1 : 0},false,now()-interval '1 hour',${JSON.stringify(resume ? checkpoint : {})}::jsonb)`;
    }).pipe(Effect.provide(Pg))
  );
  const writes: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (
        request.method !== "POST" ||
        new URL(request.url).pathname !== "/2/tweets"
      ) {
        throw new Error("Unexpected X request");
      }
      writes.push(await request.json());
      return Response.json(
        { data: { id: !resume && writes.length === 1 ? "101" : "102" } },
        { status: 201 }
      );
    }
  );
  try {
    const result = await interruptAcceptedPublish(seeded);
    const reply = {
      text: "Thanks",
      reply_settings: "verified",
      reply: { in_reply_to_tweet_id: "101" },
    };
    expect(writes).toEqual(
      resume
        ? [reply]
        : [
            {
              text: "Where?",
              reply_settings: "verified",
              poll: { options: ["Forest", "Sea"], duration_minutes: 60 },
            },
            reply,
          ]
    );
    expect(result.target).toMatchObject({
      status: "published",
      platformPostId: "101",
    });
    expect(result.attempts).toBe(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
