import { generateKeyPairSync } from "node:crypto";
import {
  ConnectionId,
  JobId,
  makeId,
  PostGroupId,
  PostId,
  PostRevisionId,
  PostTargetId,
} from "@delulu/core";
import { IdentityService, JobIntent } from "@delulu/services";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it, vi } from "vitest";
import type { AppServices } from "../src/app";
import { makeBaseLayer, makePgLayer } from "../src/base-layer";
import type { Env } from "../src/env";
import { executeJob, failJob } from "../src/execute-job";
import { makeJobRuntime } from "../src/job-runtime";

const env = {
  DATABASE_URL:
    process.env.DATABASE_URL ??
    "postgres://delulu:delulu@localhost:5432/delulu",
  DELULU_DEPLOYMENT_MODE: "self_hosted",
  ENCRYPTION_SECRET: "fail-job-test-secret",
  AS_SIGNING_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString(),
  JOBS: {
    idFromName: (key: string) => key,
    get: () => ({ fetch: async () => new Response(null, { status: 204 }) }),
  },
} as unknown as Env;
const base = makeBaseLayer(env);
const run = <A, E>(effect: Effect.Effect<A, E, AppServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(base)));

describe("exhausted publish jobs", () => {
  const setup = async () => {
    const seeded = await run(
      Effect.gen(function* () {
        const owner = yield* (yield* IdentityService).resolve({
          sub: crypto.randomUUID(),
        });
        const workspaceId = owner.personalWorkspace!.id;
        const sql = yield* SqlClient.SqlClient;
        const members = yield* sql<{
          id: string;
        }>`SELECT id FROM workspace_members WHERE workspace_id = ${workspaceId}`;
        const postId = makeId(PostId);
        const groupId = makeId(PostGroupId);
        const activeTargetId = makeId(PostTargetId);
        const supersededTargetId = makeId(PostTargetId);
        const connections = [makeId(ConnectionId), makeId(ConnectionId)];
        for (const connectionId of connections) {
          yield* sql`INSERT INTO connections (id, workspace_id, platform, profile_id, access_token)
            VALUES (${connectionId}, ${workspaceId}, 'LINKEDIN', ${crypto.randomUUID()}, 'unused')`;
        }
        yield* sql`INSERT INTO posts (id, workspace_id, status, content, created_by_member_id, source)
          VALUES (${postId}, ${workspaceId}, 'publishing',
            ${JSON.stringify({ groups: [{ id: groupId, isDefault: true, segments: [{ text: "Hello", media: [] }] }] })}::jsonb,
            ${members[0]!.id}, 'api')`;
        const settings = JSON.stringify({
          platform: "LINKEDIN",
          values: { visibility: "PUBLIC" },
        });
        yield* sql`INSERT INTO post_targets (id, post_id, connection_id, group_id, settings, status, superseded_at)
          VALUES (${activeTargetId}, ${postId}, ${connections[0]!}, ${groupId}, ${settings}::jsonb, 'publishing', NULL),
                 (${supersededTargetId}, ${postId}, ${connections[1]!}, ${groupId}, ${settings}::jsonb, 'pending', now())`;
        return {
          workspaceId,
          postId,
          activeTargetId,
          supersededTargetId,
          activeConnectionId: connections[0]!,
          secondConnectionId: connections[1]!,
        };
      })
    );
    const job = (targetId: typeof PostTargetId.Type) => ({
      id: makeId(JobId),
      workspaceId: seeded.workspaceId,
      payload: { _tag: "PublishTarget" as const, targetId },
      runAt: Date.now(),
      maxAttempts: 5,
    });
    const readState = () =>
      run(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<{
            post: string;
            active: string;
            superseded: string;
          }>`SELECT p.status AS post,
              (SELECT status FROM post_targets WHERE id = ${seeded.activeTargetId}) AS active,
              (SELECT status FROM post_targets WHERE id = ${seeded.supersededTargetId}) AS superseded
            FROM posts p WHERE p.id = ${seeded.postId}`;
          return rows[0];
        })
      );
    return { ...seeded, job, readState };
  };

  const webhooks = (workspaceIds: string[], reject = false) => {
    const intents: JobIntent[] = [];
    const layer = makeBaseLayer({
      ...env,
      DELULU_WEBHOOK_WORKSPACES: workspaceIds.join(","),
      DELULU_WEBHOOK_SVIX_TOKEN: "testsk_fixture.eu.example",
      JOBS: {
        idFromName: (key: string) => key,
        get: () => ({
          fetch: async (request: Request) => {
            intents.push(
              Schema.decodeUnknownSync(JobIntent)(await request.json())
            );
            return new Response(null, { status: reject ? 503 : 204 });
          },
        }),
      },
    });
    return { intents, layer };
  };
  const scheduler = makeJobRuntime(
    () => makePgLayer(env),
    async () => null,
    async () => undefined
  );

  it("isolates analytics delivery and drops events after reconnect", async () => {
    const { workspaceId } = await setup();
    const other = await setup();
    const connection = await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return (yield* sql<{
          connectionId: string;
          revision: string;
        }>`SELECT id AS connection_id,xmin::text AS revision FROM connections WHERE workspace_id=${workspaceId} LIMIT 1`)[0]!;
      })
    );
    const layer = makeBaseLayer({
      ...env,
      DELULU_ANALYTICS_WEBHOOK_WORKSPACES: [
        workspaceId,
        other.workspaceId,
      ].join(","),
      DELULU_WEBHOOK_SVIX_TOKEN: "testsk_fixture.eu.example",
    });
    const data = {
      connectionId: connection.connectionId,
      windowDays: 7,
      since: "2026-01-01",
      until: "2026-01-08",
    };
    const occurredAt = "2026-01-08T12:00:00.000Z";
    const job = {
      id: makeId(JobId),
      workspaceId,
      runAt: Date.now(),
      maxAttempts: 12,
      payload: {
        _tag: "DeliverAnalyticsCompletion" as const,
        ...data,
        revision: connection.revision,
        occurredAt,
      },
    };
    const eventId = "evt_" + job.id;
    const eventType = "analytics.completed";
    const send = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected request"));
    try {
      await executeJob(job, webhooks([workspaceId]).layer);
      await executeJob({ ...job, workspaceId: other.workspaceId }, layer);
      expect(send).not.toHaveBeenCalled();
      send
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(
          Response.json({ id: "msg_fixture", eventId, eventType })
        );
      await expect(executeJob(job, layer)).rejects.toThrow();
      await executeJob(job, layer);
      for (const [url, init] of send.mock.calls) {
        expect(url).toBe(
          `https://api.eu.svix.com/api/v1/app/${workspaceId}/msg`
        );
        expect(JSON.parse(String(init?.body))).toEqual({
          eventId,
          eventType,
          payload: {
            id: eventId,
            type: eventType,
            version: 1,
            workspaceId,
            occurredAt,
            data,
          },
        });
      }
      await run(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE connections SET access_token='changed' WHERE id=${connection.connectionId}`;
        })
      );
      await executeJob(job, layer);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      send.mockRestore();
    }
  });

  it("rolls back a terminal status if the scheduler cannot acknowledge its event", async () => {
    const seeded = await setup();
    const { intents, layer } = webhooks([seeded.workspaceId], true);
    await expect(
      failJob(seeded.job(seeded.activeTargetId), "Failed", layer)
    ).rejects.toThrow();
    expect(intents).toHaveLength(1);
    expect(await scheduler.receipt(intents[0]!)).toBe("aborted");
    expect(await seeded.readState()).toMatchObject({
      post: "publishing",
      active: "publishing",
    });
  });

  it("keeps unregistered workspaces out of the webhook queue", async () => {
    const seeded = await setup();
    const { intents, layer } = webhooks([]);
    await failJob(seeded.job(seeded.activeTargetId), "Failed", layer);
    expect(intents).toHaveLength(0);
    expect(await seeded.readState()).toMatchObject({ post: "failed" });
  });

  it("delivers a single committed event, retries with a stable identity and verifies conflicts", async () => {
    const seeded = await setup();
    const other = await setup();
    const { intents, layer } = webhooks([
      seeded.workspaceId,
      other.workspaceId,
    ]);
    const job = seeded.job(seeded.activeTargetId);
    await failJob(job, "PRIVATE FAILURE DETAIL", layer);
    await failJob(job, "Repeated", layer);
    expect(intents).toHaveLength(1);
    const intent = intents[0]!;
    expect(await scheduler.receipt(intent)).toBe("committed");
    await scheduler.removeReceipt(intent.receiptId);
    const delivery = intent.job!;
    expect(delivery.payload).toMatchObject({
      _tag: "DeliverPostCompletion",
      postId: seeded.postId,
      status: "failed",
      published: 0,
      failed: 1,
    });
    for (const sensitive of ["PRIVATE", "testsk_", "Hello"]) {
      expect(JSON.stringify(intent)).not.toContain(sensitive);
    }
    const eventId = "evt_" + delivery.id;
    const receipt = { eventId, eventType: "post.completed", id: "msg_fixture" };
    const send = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected request"));
    try {
      await executeJob({ ...delivery, workspaceId: other.workspaceId }, layer);
      await executeJob(delivery, base);
      expect(send).not.toHaveBeenCalled();
      send
        .mockResolvedValueOnce(new Response(null, { status: 500 }))
        .mockRejectedValueOnce(new Error("lost reply"))
        .mockResolvedValueOnce(new Response(null, { status: 409 }))
        .mockResolvedValueOnce(Response.json({ ...receipt, eventId: "wrong" }))
        .mockResolvedValueOnce(new Response(null, { status: 409 }))
        .mockResolvedValueOnce(
          Response.json({
            ...receipt,
            payload: { workspaceId: other.workspaceId },
          })
        )
        .mockResolvedValueOnce(new Response(null, { status: 409 }))
        .mockImplementationOnce(async () =>
          Response.json({
            ...receipt,
            payload: JSON.parse(String(send.mock.calls[0]![1]!.body)).payload,
          })
        )
        .mockResolvedValueOnce(Response.json(receipt, { status: 202 }));
      for (let i = 0; i < 4; i++) {
        await expect(executeJob(delivery, layer)).rejects.toThrow(
          "not confirmed"
        );
      }
      expect(await executeJob(delivery, layer)).toBeNull();
      expect(await executeJob(delivery, layer)).toBeNull();
      const url =
        "https://api.eu.svix.com/api/v1/app/" + seeded.workspaceId + "/msg";
      const first = send.mock.calls[0]![1]!;
      expect(first).toMatchObject({
        method: "POST",
        redirect: "manual",
        headers: {
          "idempotency-key": eventId,
          authorization: "Bearer testsk_fixture.eu.example",
        },
      });
      expect(JSON.parse(String(first.body))).toEqual({
        eventId,
        eventType: "post.completed",
        payload: {
          id: eventId,
          type: "post.completed",
          workspaceId: seeded.workspaceId,
          version: 1,
          occurredAt: expect.any(String),
          data: {
            postId: seeded.postId,
            revisionId: expect.any(String),
            status: "failed",
            published: 0,
            failed: 1,
          },
        },
      });
      for (const index of [0, 1, 2, 4, 6, 8]) {
        expect(send.mock.calls[index]![0]).toBe(url);
        expect(send.mock.calls[index]![1]?.body).toBe(first.body);
      }
      expect(send.mock.calls[7]![0]).toBe(
        url + "/" + eventId + "?with_content=true"
      );
      await run(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE posts SET deleted_at=now() WHERE id=${seeded.postId}`;
        })
      );
      await executeJob(delivery, layer);
      expect(send).toHaveBeenCalledTimes(9);
    } finally {
      send.mockRestore();
    }
  });

  it.each([
    "another workspace",
    "unselected revision",
    "deleted post",
    "draft post",
  ])("ignores a stale job for %s", async (scenario) => {
    const seeded = await setup();
    const active = seeded.job(seeded.activeTargetId);
    const workspaceId = await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        switch (scenario) {
          case "another workspace":
            return (yield* (yield* IdentityService).resolve({
              sub: crypto.randomUUID(),
            })).personalWorkspace!.id;
          case "unselected revision":
            yield* sql`UPDATE posts SET selected_revision_id = NULL WHERE id = ${seeded.postId}`;
            break;
          case "deleted post":
            yield* sql`UPDATE posts SET deleted_at = now() WHERE id = ${seeded.postId}`;
            break;
          case "draft post":
            yield* sql`UPDATE posts SET status = 'draft' WHERE id = ${seeded.postId}`;
            break;
          default:
            throw new Error("Unknown stale job scenario");
        }
        return active.workspaceId;
      })
    );
    const before = await seeded.readState();
    await failJob({ ...active, workspaceId }, "Attempts exhausted", base);
    expect(await seeded.readState()).toEqual(before);
  });

  function linkedInReceipt(postId: string, connectionId: string) {
    const platformPostId = "urn:li:share:12345";
    return {
      executionOutcome: {
        status: "PUBLISHED",
        result: {
          platformPostId,
          platformPostUrl:
            "https://www.linkedin.com/feed/update/" + platformPostId,
          platformId: connectionId,
          postId,
          postedAt: new Date(),
        },
      },
    };
  }

  it("waits for the last target before emitting a partial result", async () => {
    const seeded = await setup();
    const { intents, layer } = webhooks([seeded.workspaceId]);
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE post_targets SET superseded_at = NULL WHERE id = ${seeded.supersededTargetId}`;
      })
    );
    await failJob(seeded.job(seeded.activeTargetId), "Exhausted", layer);
    expect(intents).toHaveLength(0);
    expect(await seeded.readState()).toMatchObject({ post: "scheduled" });
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const receipt = linkedInReceipt(
          seeded.postId,
          seeded.secondConnectionId
        );
        yield* sql`UPDATE post_targets SET provider_state = ${JSON.stringify(receipt)}::jsonb WHERE id = ${seeded.supersededTargetId}`;
      })
    );
    await failJob(
      seeded.job(seeded.supersededTargetId),
      "Lost acknowledgment",
      layer
    );
    expect(intents).toHaveLength(1);
    expect(intents[0]?.job?.payload).toMatchObject({
      status: "partially_failed",
      published: 1,
      failed: 1,
    });
    await scheduler.removeReceipt(intents[0]!.receiptId);
  });

  it("reconciles an acknowledged publication once across concurrent failure callbacks", async () => {
    const seeded = await setup();
    const receipt = linkedInReceipt(seeded.postId, seeded.activeConnectionId);
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE post_targets SET provider_state = ${JSON.stringify(receipt)}::jsonb WHERE id = ${seeded.activeTargetId}`;
      })
    );
    const active = seeded.job(seeded.activeTargetId);
    const { intents, layer } = webhooks([seeded.workspaceId]);
    await Promise.all([
      failJob(active, "Attempts exhausted", layer),
      failJob(active, "Attempts exhausted", layer),
    ]);
    expect(intents).toHaveLength(1);
    expect(intents[0]?.job?.payload).toMatchObject({
      status: "published",
      published: 1,
      failed: 0,
    });
    await scheduler.removeReceipt(intents[0]!.receiptId);
    expect(await seeded.readState()).toEqual({
      post: "published",
      active: "published",
      superseded: "pending",
    });
  });

  it("rejects a saved LinkedIn success from a different connection on exhaustion", async () => {
    const seeded = await setup();
    const { intents, layer } = webhooks([seeded.workspaceId]);
    const receipt = linkedInReceipt(seeded.postId, seeded.secondConnectionId);
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE post_targets SET provider_state=${JSON.stringify(receipt)}::jsonb WHERE id=${seeded.activeTargetId}`;
      })
    );
    await failJob(
      seeded.job(seeded.activeTargetId),
      "Attempts exhausted",
      layer
    );
    expect(await seeded.readState()).toEqual({
      post: "failed",
      active: "failed",
      superseded: "pending",
    });
    expect(intents).toHaveLength(1);
    expect(intents[0]?.job?.payload).toMatchObject({
      status: "failed",
      published: 0,
      failed: 1,
    });
    await scheduler.removeReceipt(intents[0]!.receiptId);
  });

  it("excludes pending targets from another revision even without a supersession timestamp", async () => {
    const seeded = await setup();
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const other = makeId(PostRevisionId);
        yield* sql`INSERT INTO post_revisions (id, post_id, revision_number, content, created_by_member_id)
        SELECT ${other}, id, 2, content, created_by_member_id FROM posts WHERE id = ${seeded.postId}`;
        yield* sql`UPDATE post_targets SET revision_id = ${other}, superseded_at = NULL
        WHERE id = ${seeded.supersededTargetId}`;
      })
    );
    await failJob(
      seeded.job(seeded.supersededTargetId),
      "Stale callback",
      base
    );
    await failJob(
      seeded.job(seeded.activeTargetId),
      "Attempts exhausted",
      base
    );
    expect(await seeded.readState()).toEqual({
      post: "failed",
      active: "failed",
      superseded: "pending",
    });
  });

  it("rolls the post up from its selected targets only", async () => {
    const seeded = await setup();
    const { job, readState } = seeded;
    await failJob(job(seeded.supersededTargetId), "Attempts exhausted", base);
    expect(await readState()).toEqual({
      post: "publishing",
      active: "publishing",
      superseded: "pending",
    });
    await failJob(job(seeded.activeTargetId), "Attempts exhausted", base);
    expect(await readState()).toEqual({
      post: "failed",
      active: "failed",
      superseded: "pending",
    });
  });
});
