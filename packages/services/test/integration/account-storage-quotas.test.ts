import { ConflictError } from "@delulu/contracts";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { getPlanLimits } from "@delulu/payments/plans";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { DeploymentConfig } from "../../src/deployment";
import { EntitlementPolicy } from "../../src/entitlements";
import { IdentityService } from "../../src/identity";
import { MediaService } from "../../src/media";
import { QuotaGuard } from "../../src/quota";
import {
  PooledQuotaReservations,
  refreshAccountStorageUsage,
} from "../../src/quota-reservations";
import {
  type R2ObjectMetadata,
  type R2SealInput,
  R2Service,
} from "../../src/r2";
import { WorkspaceFileService } from "../../src/workspace-files";
import { provisionPaidSubscription } from "./paid-subscription";
import { productTestAuthConfig, productTestJobs } from "./product-policy";

const uploadEtagPattern = /^"upload-/;
const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: false,
});
const policy = EntitlementPolicy.layer.pipe(
  Layer.provide(
    DeploymentConfig.layer({
      mode: "hosted",
      registrationEnabled: true,
      version: "test",
      communityApiRatePerMinute: 120,
    })
  )
);
const reservations = PooledQuotaReservations.layer.pipe(
  Layer.provide([productTestAuthConfig, productTestJobs])
);
const quota = QuotaGuard.layer.pipe(
  Layer.provide([policy, reservations, productTestAuthConfig])
);
const failure = () =>
  new ConflictError({
    message: "Storage confirmation unavailable",
    resource: "media",
  });
const storageFixture = () => {
  const objects = new Map<string, R2ObjectMetadata>();
  const tickets = new Map<
    string,
    { sizeBytes?: number; contentType: string }
  >();
  let writes = 0;
  let failSealAfterWrite = false;
  let failRetirement = false;
  const failingKeys = new Set<string>();
  let afterSeal: (() => Promise<void>) | undefined;
  const retire = (key: string) => {
    if (failRetirement || failingKeys.has(key)) {
      throw failure();
    }
    objects.set(key, {
      size: 0,
      contentType: "application/octet-stream",
      etag: '"retired"',
      uploadState: "retired",
    });
  };
  const attempt = <A>(f: () => A | Promise<A>) =>
    Effect.tryPromise({ try: async () => f(), catch: () => failure() });
  const layer = Layer.succeed(
    R2Service,
    R2Service.of({
      configured: true,
      publicUrl: (key) => `https://assets.example.test/${key}`,
      presignPut: () => Effect.fail(failure()),
      presignVerifiedPut: (key, input) =>
        Effect.sync(() => {
          tickets.set(key, input);
          return {
            url: `https://uploads.example.test/${key}`,
            headers: {
              "content-type": input.contentType,
              "content-length": String(input.sizeBytes),
              "if-none-match": "*",
            },
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          };
        }),
      presignGet: (key) =>
        Effect.succeed(`https://downloads.example.test/${key}`),
      head: (key) =>
        objects.has(key)
          ? Effect.succeed(objects.get(key)!)
          : Effect.fail(failure()),
      hashSha256: () => Effect.fail(failure()),
      remove: (key) =>
        attempt(() => {
          if (failRetirement) {
            throw failure();
          }
          objects.delete(key);
        }),
      retireUpload: (key) => attempt(() => retire(key)),
      sealUpload: (input: R2SealInput) =>
        attempt(async () => {
          const existing = objects.get(input.destinationKey);
          if (existing?.uploadState === "retired") {
            throw failure();
          }
          if (!existing) {
            const source = objects.get(input.sourceKey);
            if (
              source?.etag !== input.expectedETag ||
              source.size !== input.expectedSize ||
              source.contentType !== input.contentType
            ) {
              throw failure();
            }
            if (
              input.expectedSha256 &&
              input.expectedSha256 !== "a".repeat(64)
            ) {
              throw failure();
            }
            writes++;
            objects.set(input.destinationKey, {
              ...source,
              uploadState: "sealed",
              uploadFingerprint: input.expectedETag,
            });
          }
          if (failSealAfterWrite) {
            throw failure();
          }
          retire(input.sourceKey);
          await afterSeal?.();
          return objects.get(input.destinationKey)!;
        }),
    })
  );
  const app = Layer.mergeAll(
    IdentityService.layer,
    quota,
    reservations,
    MediaService.layer.pipe(Layer.provide([quota, layer, productTestJobs])),
    WorkspaceFileService.layer.pipe(Layer.provide([quota, layer]))
  ).pipe(Layer.provideMerge(Pg));
  return {
    objects,
    tickets,
    failingKeys,
    app,
    get writes() {
      return writes;
    },
    set failSeal(value: boolean) {
      failSealAfterWrite = value;
    },
    set failRetire(value: boolean) {
      failRetirement = value;
    },
    set afterSeal(value: (() => Promise<void>) | undefined) {
      afterSeal = value;
    },
    upload: (key: string, size: number, contentType = "image/png") =>
      objects.set(key, {
        size,
        contentType,
        etag: `"upload-${crypto.randomUUID()}"`,
      }),
  };
};
const ownerFixture = Effect.gen(function* () {
  const owner = yield* (yield* IdentityService).resolve({
    sub: crypto.randomUUID(),
  });
  yield* provisionPaidSubscription(owner.user.id);
  return { owner, workspaceId: owner.personalWorkspace!.id };
});
const mediaInput = (
  workspaceId: Parameters<
    MediaService["Service"]["createUploads"]
  >[0]["workspaceId"],
  sizeBytes = 64
) => ({
  workspaceId,
  files: [{ filename: "photo.png", contentType: "image/png", sizeBytes }],
});
const fileInput = (f: Effect.Success<typeof ownerFixture>) => ({
  workspaceId: f.workspaceId,
  userId: f.owner.user.id,
  logicalPath: `uploads/${crypto.randomUUID()}.txt`,
  filename: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 64,
  sha256: "a".repeat(64),
  visibility: "private" as const,
  source: "upload" as const,
});

describe("account storage admission and durable upload outcomes", () => {
  it("rejects missing declared size before issuing any capability or reservation", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const service = yield* MediaService;
        const sql = yield* SqlClient.SqlClient;
        const result = yield* service
          .createUploads({
            workspaceId: f.workspaceId,
            files: [{ filename: "old.png", contentType: "image/png" }],
          })
          .pipe(Effect.flip);
        expect(result._tag).toBe("ValidationError");
        expect(s.tickets.size).toBe(0);
        expect(
          (yield* sql<{
            count: string;
          }>`SELECT count(*)::text AS count FROM quota_reservations WHERE workspace_id=${f.workspaceId}`)[0]
            ?.count
        ).toBe("0");
      }).pipe(Effect.provide(s.app))
    );
  });
  it("admits one concurrent pending upload at the remaining byte boundary", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const service = yield* MediaService;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE subscriptions SET media_storage_bytes=${getPlanLimits("ECHO").mediaStorageBytes - 100} WHERE billing_owner_user_id=${f.owner.user.id}`;
        const results = yield* Effect.all(
          Array.from({ length: 8 }, () =>
            service.createUploads(mediaInput(f.workspaceId)).pipe(Effect.result)
          ),
          { concurrency: "unbounded" }
        );
        expect(results.filter((r) => r._tag === "Success")).toHaveLength(1);
        expect(s.tickets.size).toBe(1);
        expect(
          (yield* sql<{
            amount: string;
          }>`SELECT sum(amount)::text AS amount FROM quota_reservations WHERE workspace_id=${f.workspaceId} AND status='pending' AND hold_until_settled`)[0]
            ?.amount
        ).toBe("64");
      }).pipe(Effect.provide(s.app))
    );
  });
  it("pins one source and commits actual concurrent completion exactly once", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const service = yield* MediaService;
        const sql = yield* SqlClient.SqlClient;
        const [ticket] = yield* service.createUploads(
          mediaInput(f.workspaceId)
        );
        const key = new URL(ticket!.uploadUrl).pathname.slice(1);
        s.upload(key, 64);
        expect(key).not.toBe(ticket!.bucketKey);
        expect(ticket!.uploadHeaders["if-none-match"]).toBe("*");
        expect(ticket!.uploadHeaders["content-length"]).toBe("64");
        const results = yield* Effect.all(
          Array.from({ length: 6 }, () =>
            service.complete({
              workspaceId: f.workspaceId,
              mediaIds: [ticket!.mediaId],
            })
          ),
          { concurrency: "unbounded" }
        );
        expect(results.every((r) => r[0]?.status === "ready")).toBe(true);
        expect(s.writes).toBe(1);
        expect(s.objects.get(key)?.size).toBe(0);
        expect(
          (yield* sql<{
            usage: string;
          }>`SELECT media_storage_bytes::text AS usage FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.usage
        ).toBe("64");
        expect(
          (yield* sql<{
            count: string;
          }>`SELECT count(*)::text AS count FROM quota_reservations WHERE workspace_id=${f.workspaceId} AND status='committed'`)[0]
            ?.count
        ).toBe("1");
        const row = yield* sql<{
          uploadEtag: string;
        }>`SELECT upload_etag FROM media WHERE id=${ticket!.mediaId}`;
        expect(row[0]?.uploadEtag).toMatch(uploadEtagPattern);
        const mutation =
          yield* sql`UPDATE media SET upload_etag='"replacement"' WHERE id=${ticket!.mediaId}`.pipe(
            Effect.result
          );
        expect(mutation._tag).toBe("Failure");
      }).pipe(Effect.provide(s.app))
    );
  });
  it("keeps an uncertain final write held and recovers the same selection without another write", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const service = yield* MediaService;
        const sql = yield* SqlClient.SqlClient;
        const [ticket] = yield* service.createUploads(
          mediaInput(f.workspaceId)
        );
        s.upload(new URL(ticket!.uploadUrl).pathname.slice(1), 64);
        s.failSeal = true;
        expect(
          (yield* service
            .complete({
              workspaceId: f.workspaceId,
              mediaIds: [ticket!.mediaId],
            })
            .pipe(Effect.result))._tag
        ).toBe("Failure");
        const held = yield* sql<{
          status: string;
          reservationStatus: string;
        }>`SELECT m.status,r.status AS reservation_status FROM media m JOIN quota_reservations r ON r.id=m.storage_reservation_id WHERE m.id=${ticket!.mediaId}`;
        expect(held[0]).toEqual({
          status: "pending",
          reservationStatus: "pending",
        });
        s.failSeal = false;
        expect(
          (yield* service.complete({
            workspaceId: f.workspaceId,
            mediaIds: [ticket!.mediaId],
          }))[0]?.status
        ).toBe("ready");
        expect(s.writes).toBe(1);
      }).pipe(Effect.provide(s.app))
    );
  });
  it("releases expired upload capacity only after both object fences are confirmed", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const service = yield* MediaService;
        const sql = yield* SqlClient.SqlClient;
        const [ticket] = yield* service.createUploads(
          mediaInput(f.workspaceId)
        );
        s.upload(new URL(ticket!.uploadUrl).pathname.slice(1), 64);
        yield* sql`UPDATE media SET upload_expires_at=now()-interval '1 day' WHERE id=${ticket!.mediaId}`;
        s.failRetire = true;
        expect(
          (yield* service
            .cleanupUpload(f.workspaceId, ticket!.mediaId)
            .pipe(Effect.result))._tag
        ).toBe("Failure");
        expect(
          (yield* sql<{
            status: string;
          }>`SELECT status FROM quota_reservations WHERE workspace_id=${f.workspaceId}`)[0]
            ?.status
        ).toBe("pending");
        s.failRetire = false;
        yield* service.cleanupUpload(f.workspaceId, ticket!.mediaId);
        yield* service.cleanupUpload(f.workspaceId, ticket!.mediaId);
        expect(
          (yield* sql<{
            status: string;
          }>`SELECT status FROM quota_reservations WHERE workspace_id=${f.workspaceId}`)[0]
            ?.status
        ).toBe("released");
        expect(s.objects.get(ticket!.bucketKey)?.size).toBe(0);
      }).pipe(Effect.provide(s.app))
    );
  });
  it("does not accept a legacy pending upload or a mismatched declared object", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const service = yield* MediaService;
        const sql = yield* SqlClient.SqlClient;
        const [ticket] = yield* service.createUploads(
          mediaInput(f.workspaceId)
        );
        s.upload(new URL(ticket!.uploadUrl).pathname.slice(1), 65);
        expect(
          (yield* service
            .complete({
              workspaceId: f.workspaceId,
              mediaIds: [ticket!.mediaId],
            })
            .pipe(Effect.flip))._tag
        ).toBe("ConflictError");
        expect(s.writes).toBe(0);
        const id = `media_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
        yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,status,size_bytes) VALUES(${id},${f.workspaceId},${id},'https://assets.example.test/legacy','image','pending',0)`;
        expect(
          (yield* service
            .complete({ workspaceId: f.workspaceId, mediaIds: [id] })
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
      }).pipe(Effect.provide(s.app))
    );
  });
  it("reserves workspace files before upload and refunds only after deletion confirmation", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const files = yield* WorkspaceFileService;
        const sql = yield* SqlClient.SqlClient;
        const ticket = yield* files.createUpload(fileInput(f));
        const staging = new URL(ticket.uploadUrl).pathname.slice(1);
        s.upload(staging, 64, "text/plain");
        const versions = yield* sql<{
          bucketKey: string;
        }>`SELECT bucket_key FROM workspace_file_versions WHERE id=${ticket.versionId}`;
        expect(versions[0]?.bucketKey).not.toBe(staging);
        const result = yield* files.completeUpload(
          f.workspaceId,
          ticket.file.id,
          ticket.versionId,
          f.owner.user.id
        );
        expect(result.status).toBe("available");
        yield* files.completeUpload(
          f.workspaceId,
          ticket.file.id,
          ticket.versionId,
          f.owner.user.id
        );
        expect(s.writes).toBe(1);
        s.failRetire = true;
        expect(
          (yield* files
            .remove(f.workspaceId, ticket.file.id, f.owner.user.id)
            .pipe(Effect.result))._tag
        ).toBe("Failure");
        expect(
          (yield* sql<{
            usage: string;
          }>`SELECT media_storage_bytes::text AS usage FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.usage
        ).toBe("64");
        s.failRetire = false;
        yield* files.runDeletionCleanup(100);
        expect(
          (yield* sql<{
            usage: string;
          }>`SELECT media_storage_bytes::text AS usage FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.usage
        ).toBe("0");
        expect(s.objects.get(versions[0]!.bucketKey)?.size).toBe(0);
      }).pipe(Effect.provide(s.app))
    );
  });
  it("releases an abandoned file's durable hold through expiry cleanup", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const files = yield* WorkspaceFileService;
        const sql = yield* SqlClient.SqlClient;
        const ticket = yield* files.createUpload(fileInput(f));
        yield* sql`UPDATE workspace_files SET upload_expires_at=now()-interval '1 day' WHERE id=${ticket.file.id}`;
        yield* files.runDeletionCleanup(100);
        expect(
          (yield* sql<{
            status: string;
          }>`SELECT r.status FROM quota_reservations r JOIN workspace_file_versions v ON v.storage_reservation_id=r.id WHERE v.id=${ticket.versionId}`)[0]
            ?.status
        ).toBe("released");
        expect(
          (yield* files
            .get(f.workspaceId, ticket.file.id, f.owner.user.id)
            .pipe(Effect.flip))._tag
        ).toBe("NotFoundError");
      }).pipe(Effect.provide(s.app))
    );
  });
  it("does not count expired abandoned uploads toward the pending upload cap", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const files = yield* WorkspaceFileService;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO workspace_files (id,workspace_id,owner_user_id,logical_path,filename,visibility,source,status,upload_expires_at)
          SELECT 'wsf_abandoned_' || ${crypto.randomUUID()} || '_' || n, ${f.workspaceId}, ${f.owner.user.id}, 'abandoned/' || n || '.txt', n || '.txt', 'private', 'upload', 'pending', now() - interval '1 hour'
          FROM generate_series(1, 100) AS n`;
        const ticket = yield* files.createUpload(fileInput(f));
        expect(ticket.file.status).toBe("pending");
        yield* sql`UPDATE workspace_files SET upload_expires_at = now() + interval '1 hour' WHERE workspace_id = ${f.workspaceId} AND logical_path LIKE 'abandoned/%'`;
        expect(
          (yield* files.createUpload(fileInput(f)).pipe(Effect.flip))._tag
        ).toBe("ConflictError");
        // The sweep is global; do not leave a backlog for later runs.
        yield* sql`DELETE FROM workspace_files WHERE workspace_id = ${f.workspaceId} AND logical_path LIKE 'abandoned/%'`;
      }).pipe(Effect.provide(s.app))
    );
  });
  it("keeps sweeping abandoned workspace files when one file's storage cleanup fails", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const files = yield* WorkspaceFileService;
        const sql = yield* SqlClient.SqlClient;
        const failing = yield* files.createUpload(fileInput(f));
        const healthy = yield* files.createUpload(fileInput(f));
        yield* sql`UPDATE workspace_files SET upload_expires_at = now() - interval '2 days' WHERE id = ${failing.file.id}`;
        yield* sql`UPDATE workspace_files SET upload_expires_at = now() - interval '1 day' WHERE id = ${healthy.file.id}`;
        const failingKey = yield* sql<{
          bucketKey: string;
        }>`SELECT bucket_key FROM workspace_file_versions WHERE id = ${failing.versionId}`;
        s.failingKeys.add(failingKey[0]!.bucketKey);
        yield* files.runDeletionCleanup(100);
        const holds = yield* sql<{
          versionId: string;
          status: string;
        }>`SELECT v.id AS version_id, r.status FROM quota_reservations r JOIN workspace_file_versions v ON v.storage_reservation_id = r.id WHERE v.id IN (${failing.versionId}, ${healthy.versionId})`;
        expect(
          Object.fromEntries(holds.map((row) => [row.versionId, row.status]))
        ).toEqual({
          [failing.versionId]: "pending",
          [healthy.versionId]: "released",
        });
        expect(
          (yield* sql<{
            attempts: number;
          }>`SELECT attempts FROM workspace_file_deletions WHERE file_id = ${failing.file.id}`)[0]
            ?.attempts
        ).toBe(1);
        s.failingKeys.clear();
        yield* files.runDeletionCleanup(100);
        expect(
          (yield* sql<{
            status: string;
          }>`SELECT r.status FROM quota_reservations r JOIN workspace_file_versions v ON v.storage_reservation_id = r.id WHERE v.id = ${failing.versionId}`)[0]
            ?.status
        ).toBe("released");
      }).pipe(Effect.provide(s.app))
    );
  });
  it("releases upload holds of a deleted workspace against its recorded payer", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const files = yield* WorkspaceFileService;
        const media = yield* MediaService;
        const sql = yield* SqlClient.SqlClient;
        const file = yield* files.createUpload(fileInput(f));
        const [ticket] = yield* media.createUploads(mediaInput(f.workspaceId));
        yield* sql`UPDATE workspaces SET deleted_at = now() WHERE id = ${f.workspaceId}`;
        yield* sql`UPDATE workspace_files SET upload_expires_at = now() - interval '1 day' WHERE id = ${file.file.id}`;
        yield* sql`UPDATE media SET upload_expires_at = now() - interval '1 day' WHERE id = ${ticket!.mediaId}`;
        yield* files.runDeletionCleanup(100);
        expect(
          yield* media.cleanupUpload(f.workspaceId, ticket!.mediaId)
        ).toBeNull();
        expect(
          (yield* sql<{
            status: string;
          }>`SELECT status FROM quota_reservations WHERE workspace_id = ${f.workspaceId} ORDER BY status`).map(
            (row) => row.status
          )
        ).toEqual(["released", "released"]);
        expect(
          (yield* sql<{
            released: boolean;
          }>`SELECT storage_charge_released_at IS NOT NULL AS released FROM media WHERE id = ${ticket!.mediaId}`)[0]
            ?.released
        ).toBe(true);
        // Normal admission still rejects the deleted workspace.
        expect(
          (yield* media
            .createUploads(mediaInput(f.workspaceId))
            .pipe(Effect.flip))._tag
        ).toBe("ForbiddenError");
      }).pipe(Effect.provide(s.app))
    );
  });
  it("stops charging stored bytes of a deleted workspace", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const service = yield* MediaService;
        const sql = yield* SqlClient.SqlClient;
        const [ticket] = yield* service.createUploads(
          mediaInput(f.workspaceId)
        );
        s.upload(new URL(ticket!.uploadUrl).pathname.slice(1), 64);
        yield* service.complete({
          workspaceId: f.workspaceId,
          mediaIds: [ticket!.mediaId],
        });
        const usage = () =>
          sql<{
            usage: string;
          }>`SELECT media_storage_bytes::text AS usage FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`.pipe(
            Effect.map((rows) => rows[0]?.usage)
          );
        expect(yield* usage()).toBe("64");
        const account = yield* sql<{
          billingAccountId: string;
        }>`SELECT billing_account_id FROM workspaces WHERE id = ${f.workspaceId}`;
        yield* sql`UPDATE workspaces SET deleted_at = now() WHERE id = ${f.workspaceId}`;
        yield* refreshAccountStorageUsage(account[0]!.billingAccountId);
        expect(yield* usage()).toBe("0");
      }).pipe(Effect.provide(s.app))
    );
  });
  it("records a confirmed seal even when account access ends before database finalization", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const service = yield* MediaService;
        const sql = yield* SqlClient.SqlClient;
        const [ticket] = yield* service.createUploads(
          mediaInput(f.workspaceId)
        );
        s.upload(new URL(ticket!.uploadUrl).pathname.slice(1), 64);
        s.afterSeal = () =>
          Effect.runPromise(
            sql`UPDATE subscriptions SET status='expired' WHERE billing_owner_user_id=${f.owner.user.id}`.pipe(
              Effect.orDie,
              Effect.asVoid
            )
          );
        expect(
          (yield* service.complete({
            workspaceId: f.workspaceId,
            mediaIds: [ticket!.mediaId],
          }))[0]?.status
        ).toBe("ready");
        expect(
          (yield* sql<{
            usage: string;
          }>`SELECT media_storage_bytes::text AS usage FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.usage
        ).toBe("64");
        expect(
          (yield* service
            .createUploads(mediaInput(f.workspaceId))
            .pipe(Effect.flip))._tag
        ).toBe("ForbiddenError");
      }).pipe(Effect.provide(s.app))
    );
  });
  it("cannot finalize a sealed upload after cleanup has won the database state transition", async () => {
    const s = storageFixture();
    await Effect.runPromise(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const service = yield* MediaService;
        const sql = yield* SqlClient.SqlClient;
        const [ticket] = yield* service.createUploads(
          mediaInput(f.workspaceId)
        );
        s.upload(new URL(ticket!.uploadUrl).pathname.slice(1), 64);
        s.afterSeal = () =>
          Effect.runPromise(
            Effect.gen(function* () {
              yield* sql`UPDATE media SET upload_expires_at=now()-interval '1 day' WHERE id=${ticket!.mediaId}`;
              yield* service.cleanupUpload(f.workspaceId, ticket!.mediaId);
            }).pipe(Effect.orDie)
          );
        expect(
          (yield* service
            .complete({
              workspaceId: f.workspaceId,
              mediaIds: [ticket!.mediaId],
            })
            .pipe(Effect.flip))._tag
        ).toBe("ConflictError");
        expect(
          (yield* sql<{
            status: string;
            released: boolean;
          }>`SELECT status,storage_charge_released_at IS NOT NULL AS released FROM media WHERE id=${ticket!.mediaId}`)[0]
        ).toEqual({ status: "failed", released: true });
        expect(
          (yield* sql<{
            usage: string;
          }>`SELECT media_storage_bytes::text AS usage FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.usage
        ).toBe("0");
        expect(s.objects.get(ticket!.bucketKey)?.size).toBe(0);
      }).pipe(Effect.provide(s.app))
    );
  });
});
