import { generateKeyPairSync } from "node:crypto";
import { type AuthContext, JobId, MediaId, makeId } from "@delulu/core";
import type { ArticleContent } from "@delulu/core/domain/content";
import {
  ArticleService,
  IdentityService,
  type JobIntent,
} from "@delulu/services";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import type { AppServices } from "../src/app";
import { makeBaseLayer } from "../src/base-layer";
import type { Env } from "../src/env";
import { executeJob } from "../src/execute-job";

const emptyContent: typeof ArticleContent.Type = {
  title: "Account-fenced article",
  summary: "",
  document: { version: 1, blocks: [] },
};

describe("article authoring and media reclamation", () => {
  it.each([
    "create",
    "save",
  ] as const)("rejects an image reclaimed while %s waits for the account fence", async (operation) => {
    let entered!: (transactionId: string) => void;
    const prepared = new Promise<string>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const base = makeBaseLayer({
      DATABASE_URL:
        process.env.DATABASE_URL ??
        "postgres://delulu:delulu@localhost:5432/delulu",
      DELULU_DEPLOYMENT_MODE: "self_hosted",
      ENCRYPTION_SECRET: "article-reclaim-test-secret",
      AS_SIGNING_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
      JOBS: {
        idFromName: (key: string) => key,
        get: () => ({
          fetch: async (request: Request) => {
            const intent = (await request.json()) as JobIntent;
            if (intent.job?.payload._tag === "DeleteMediaObject") {
              entered(intent.transactionId);
              await gate;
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
        const auth: AuthContext = {
          userId: owner.user.id,
          credential: "session",
          scopes: "full",
        };
        const sql = yield* SqlClient.SqlClient;
        const mediaId = makeId(MediaId);
        yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status) VALUES(${mediaId},${workspaceId},${mediaId},'https://assets.example.test/image.png','image','image/png',64,'ready')`;
        const existing =
          operation === "save"
            ? yield* (yield* ArticleService).create(auth, workspaceId, {
                content: emptyContent,
                idempotencyKey: crypto.randomUUID(),
              })
            : null;
        return { workspaceId, auth, mediaId, existing };
      })
    );
    const reclaim = executeJob(
      {
        id: makeId(JobId),
        workspaceId: f.workspaceId,
        payload: { _tag: "ReclaimMedia", mediaId: f.mediaId },
        runAt: Date.now(),
        maxAttempts: 5,
      },
      base
    );
    const transactionId = await prepared;
    const content: typeof ArticleContent.Type = {
      ...emptyContent,
      document: {
        version: 1,
        blocks: [{ type: "image", media: { id: f.mediaId } }],
      },
    };
    const write = run(
      Effect.gen(function* () {
        const articles = yield* ArticleService;
        return yield* (
          f.existing
            ? articles.save(f.auth, f.workspaceId, f.existing.id, {
                expectedVersion: 1,
                content,
              })
            : articles.create(f.auth, f.workspaceId, {
                content,
                idempotencyKey: crypto.randomUUID(),
              })
        ).pipe(Effect.result);
      })
    );
    try {
      await expect
        .poll(
          () =>
            run(
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                const rows = yield* sql<{
                  waiting: boolean;
                }>`SELECT EXISTS(SELECT 1 FROM pg_stat_activity blocked JOIN pg_stat_activity blocker ON blocker.pid=ANY(pg_blocking_pids(blocked.pid)) WHERE blocker.backend_xid::text=${transactionId} AND blocked.wait_event_type='Lock' AND blocked.query LIKE '%billing_accounts%FOR UPDATE%') AS waiting`;
                return rows[0]?.waiting;
              })
            ),
          { timeout: 2000 }
        )
        .toBe(true);
    } finally {
      release();
    }
    await reclaim;
    const result = await write;
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure._tag).toBe("ValidationError");
    }
    const state = await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{
          revisions: string;
          deleted: boolean;
        }>`SELECT (SELECT count(*) FROM article_revisions r JOIN articles a ON a.id=r.article_id WHERE a.workspace_id=${f.workspaceId})::text AS revisions,deleted_at IS NOT NULL AS deleted FROM media WHERE id=${f.mediaId}`;
        return rows[0];
      })
    );
    expect(state).toEqual({
      revisions: operation === "save" ? "1" : "0",
      deleted: true,
    });
  });
});
