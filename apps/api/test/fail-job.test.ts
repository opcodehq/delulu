import { generateKeyPairSync } from "node:crypto";
import {
  ConnectionId,
  JobId,
  makeId,
  PostGroupId,
  PostId,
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
  it("rolls the post up from its selected targets only", async () => {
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
