import { generateKeyPairSync } from "node:crypto";
import { JobId, MediaId, makeId } from "@delulu/core";
import { IdentityService, type JobIntent } from "@delulu/services";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import type { AppServices } from "../src/app";
import { makeBaseLayer } from "../src/base-layer";
import type { Env } from "../src/env";
import { executeJob } from "../src/execute-job";

describe("media cleanup after workspace deletion", () => {
  it.each([
    "ReclaimMedia",
    "SweepPendingMedia",
  ] as const)("%s still settles media of a soft-deleted workspace", async (tag) => {
    const enqueued: string[] = [];
    const base = makeBaseLayer({
      DATABASE_URL:
        process.env.DATABASE_URL ??
        "postgres://delulu:delulu@localhost:5432/delulu",
      DELULU_DEPLOYMENT_MODE: "self_hosted",
      ENCRYPTION_SECRET: "deleted-workspace-cleanup-secret",
      AS_SIGNING_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
      JOBS: {
        idFromName: (key: string) => key,
        get: () => ({
          fetch: async (request: Request) => {
            const intent = (await request.json()) as JobIntent;
            if (intent.job) {
              enqueued.push(intent.job.payload._tag);
            }
            return new Response(null, { status: 204 });
          },
        }),
      },
    } as unknown as Env);
    const run = <A, E>(effect: Effect.Effect<A, E, AppServices>) =>
      Effect.runPromise(effect.pipe(Effect.provide(base)));
    const f = await run(
      Effect.gen(function* () {
        const owner = yield* (yield* IdentityService).resolve({
          sub: crypto.randomUUID(),
        });
        const workspaceId = owner.personalWorkspace!.id;
        const sql = yield* SqlClient.SqlClient;
        const mediaId = makeId(MediaId);
        yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status,created_at)
          VALUES(${mediaId},${workspaceId},${mediaId},'https://assets.example.test/image.png','image','image/png',64,
            ${tag === "SweepPendingMedia" ? "pending" : "ready"},now() - interval '1 day')`;
        yield* sql`UPDATE workspaces SET deleted_at = now() WHERE id = ${workspaceId}`;
        return { workspaceId, mediaId };
      })
    );
    await executeJob(
      {
        id: makeId(JobId),
        workspaceId: f.workspaceId,
        payload:
          tag === "ReclaimMedia"
            ? { _tag: "ReclaimMedia", mediaId: f.mediaId }
            : { _tag: "SweepPendingMedia" },
        runAt: Date.now(),
        maxAttempts: 5,
      },
      base
    );
    const deleted = await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{
          deleted: boolean;
        }>`SELECT deleted_at IS NOT NULL AS deleted FROM media WHERE id = ${f.mediaId}`;
        return rows[0]?.deleted;
      })
    );
    expect(deleted).toBe(true);
    expect(enqueued).toContain("DeleteMediaObject");
  });
});
