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
import { IdentityService } from "@delulu/services";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import type { AppServices } from "../src/app";
import { makeBaseLayer } from "../src/base-layer";
import type { Env } from "../src/env";
import { failJob } from "../src/execute-job";

const base = makeBaseLayer({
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
} as unknown as Env);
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
        return { workspaceId, postId, activeTargetId, supersededTargetId };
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

  it("reconciles an acknowledged publication once across concurrent failure callbacks", async () => {
    const seeded = await setup();
    const receipt = {
      executionOutcome: {
        status: "PUBLISHED",
        result: {
          platformPostId: "confirmed",
          platformPostUrl: "https://example.test/confirmed",
          platformId: "LINKEDIN",
          postId: seeded.postId,
          postedAt: new Date(),
        },
      },
    };
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE post_targets SET provider_state = ${JSON.stringify(receipt)}::jsonb WHERE id = ${seeded.activeTargetId}`;
      })
    );
    const active = seeded.job(seeded.activeTargetId);
    await Promise.all([
      failJob(active, "Attempts exhausted", base),
      failJob(active, "Attempts exhausted", base),
    ]);
    expect(await seeded.readState()).toEqual({
      post: "published",
      active: "published",
      superseded: "pending",
    });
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
