import {
  ConflictError,
  type MediaView,
  NotFoundError,
  ValidationError,
} from "@delulu/contracts";
import { MediaId, makeId, type WorkspaceId } from "@delulu/core";
import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { JobService } from "./jobs";
import { type ProductQuotaError, QuotaGuard } from "./quota";
import { refreshAccountStorageUsage } from "./quota-reservations";
import { R2Service } from "./r2";

type MediaOutput = typeof MediaView.Type;
const mediaTypeFor = (contentType: string): MediaOutput["mediaType"] => {
  if (contentType.startsWith("image/")) {
    return "image";
  }
  if (contentType.startsWith("video/")) {
    return "video";
  }
  return "document";
};
const mediaRow = (row: Record<string, unknown>): MediaOutput => ({
  id: String(row.id),
  bucketKey: String(row.bucketKey),
  url: String(row.url),
  mediaType: row.mediaType as MediaOutput["mediaType"],
  mimeType: row.mimeType === null ? null : String(row.mimeType),
  sizeBytes: String(row.sizeBytes),
  width: row.width === null ? null : Number(row.width),
  height: row.height === null ? null : Number(row.height),
  durationSeconds:
    row.durationSeconds === null ? null : Number(row.durationSeconds),
  thumbnails: row.thumbnails as readonly string[],
  altText: row.altText === null ? null : String(row.altText),
  status: row.status as MediaOutput["status"],
  createdAt: new Date(row.createdAt as string | Date).toISOString(),
});

const MAX_IMPORT_BYTES = 250 * 1024 * 1024;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const PRIVATE_IPV4 =
  /^(?:0\.|10\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|127\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.(?:0\.|0\.2\.|168\.)|198\.(?:1[89]\.|51\.100\.)|203\.0\.113\.|(?:22[4-9]|2[3-5]\d)\.)/;
const PRIVATE_IPV6 = /^\[(?:f[cd]|fe[89ab]|ff|2001:db8)/;
const GOOGLE_DRIVE_FILE_PATH = /^\/file\/d\/([^/]+)/;

const publicHttpsUrl = (value: string): URL => {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname.endsWith(".local") ||
    PRIVATE_IPV4.test(hostname) ||
    hostname === "[::]" ||
    hostname === "[::1]" ||
    PRIVATE_IPV6.test(hostname) ||
    hostname.startsWith("[::ffff:")
  ) {
    throw new Error("Only public HTTPS media URLs are supported");
  }
  return url;
};

const assertPublicResolution = async (url: URL) => {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (IPV4.test(hostname) || hostname.includes(":")) {
    return;
  }
  const answers = await Promise.all(
    ["A", "AAAA"].map(async (type) => {
      const lookup = new URL("https://cloudflare-dns.com/dns-query");
      lookup.searchParams.set("name", hostname);
      lookup.searchParams.set("type", type);
      const response = await fetch(lookup, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        throw new Error("Unable to validate media source DNS");
      }
      return (await response.json()) as {
        Answer?: readonly { data: string; type: number }[];
      };
    })
  );
  const addresses = answers.flatMap((answer) =>
    (answer.Answer ?? [])
      .filter((entry) => entry.type === 1 || entry.type === 28)
      .map((entry) => entry.data)
  );
  if (
    addresses.length === 0 ||
    addresses.some((address) => {
      try {
        publicHttpsUrl(
          `https://${address.includes(":") ? `[${address}]` : address}`
        );
        return false;
      } catch {
        return true;
      }
    })
  ) {
    throw new Error("Media source DNS does not resolve to public addresses");
  }
};

const normalizeImportUrl = (value: string): URL => {
  const url = publicHttpsUrl(value);
  if (url.hostname === "drive.google.com") {
    const fileMatch = url.pathname.match(GOOGLE_DRIVE_FILE_PATH);
    const id = fileMatch?.[1] ?? url.searchParams.get("id");
    if (!id) {
      throw new Error("The public Google Drive URL has no file id");
    }
    return new URL(
      `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`
    );
  }
  return url;
};

export class MediaService extends Context.Service<
  MediaService,
  {
    readonly list: (
      workspaceId: WorkspaceId,
      limit: number,
      offset: number
    ) => Effect.Effect<{
      data: readonly MediaOutput[];
      total: number;
      limit: number;
      offset: number;
    }>;
    readonly get: (
      workspaceId: WorkspaceId,
      mediaId: string
    ) => Effect.Effect<MediaOutput, NotFoundError>;
    readonly createUploads: (input: {
      workspaceId: WorkspaceId;
      files: readonly {
        filename: string;
        contentType: string;
        sizeBytes?: number;
        width?: number;
        height?: number;
        durationSeconds?: number;
        thumbnails?: readonly string[];
        altText?: string;
      }[];
    }) => Effect.Effect<
      readonly {
        mediaId: string;
        bucketKey: string;
        uploadUrl: string;
        uploadHeaders: Readonly<Record<string, string>>;
        expiresAt: string;
      }[],
      ConflictError | ProductQuotaError | ValidationError
    >;
    readonly complete: (input: {
      workspaceId: WorkspaceId;
      mediaIds: readonly string[];
    }) => Effect.Effect<
      readonly MediaOutput[],
      ConflictError | NotFoundError | ProductQuotaError | ValidationError
    >;
    readonly importFromUrl: (input: {
      readonly workspaceId: WorkspaceId;
      readonly url: string;
      readonly filename?: string;
      readonly altText?: string;
      readonly idempotencyKey?: string;
    }) => Effect.Effect<
      MediaOutput,
      ConflictError | ProductQuotaError | ValidationError
    >;
    readonly cleanupUpload: (
      workspaceId: string,
      mediaId: string
    ) => Effect.Effect<number | null, ConflictError | ProductQuotaError>;
    readonly remove: (
      workspaceId: WorkspaceId,
      mediaId: string
    ) => Effect.Effect<void, NotFoundError>;
  }
>()("@delulu/services/MediaService") {
  static readonly layer = Layer.effect(
    MediaService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const r2 = yield* R2Service;
      const quota = yield* QuotaGuard;
      const jobs = yield* JobService;
      const list = Effect.fn("MediaService.list")(function* (
        workspaceId: WorkspaceId,
        limit: number,
        offset: number
      ) {
        const rows = yield* sql<
          Record<string, unknown>
        >`SELECT id, bucket_key, url, media_type, mime_type,
          size_bytes::text, width, height, duration_seconds, thumbnails, alt_text, status, created_at
          FROM media WHERE workspace_id = ${workspaceId} AND deleted_at IS NULL ORDER BY created_at DESC
          LIMIT ${limit} OFFSET ${offset}`.pipe(Effect.orDie);
        const totals = yield* sql<{
          count: string;
        }>`SELECT count(*)::text AS count FROM media WHERE workspace_id = ${workspaceId} AND deleted_at IS NULL`.pipe(
          Effect.orDie
        );
        return {
          data: rows.map(mediaRow),
          total: Number(totals[0]?.count ?? 0),
          limit,
          offset,
        };
      });
      const prepareUploads = Effect.fn("MediaService.prepareUploads")(
        function* (
          input: Parameters<MediaService["Service"]["createUploads"]>[0],
          boundedServerImport = false
        ) {
          for (const file of input.files) {
            if (
              (!boundedServerImport && file.sizeBytes === undefined) ||
              (file.sizeBytes !== undefined &&
                (!Number.isSafeInteger(file.sizeBytes) ||
                  file.sizeBytes < 0 ||
                  file.sizeBytes > MAX_IMPORT_BYTES))
            ) {
              return yield* new ValidationError({
                message:
                  "Include the file size when starting an upload. Refresh or update your client and try again.",
                issues: [
                  {
                    path: "files.sizeBytes",
                    message: "A file size between 0 and 250 MB is required",
                  },
                ],
              });
            }
          }
          return yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* quota.requireActive(input.workspaceId);
                const outputs: {
                  mediaId: string;
                  bucketKey: string;
                  uploadUrl: string;
                  uploadHeaders: Readonly<Record<string, string>>;
                  expiresAt: string;
                }[] = [];
                for (const file of input.files) {
                  const mediaId = makeId(MediaId);
                  const extension = file.filename.includes(".")
                    ? file.filename
                        .slice(file.filename.lastIndexOf("."))
                        .replace(/[^.a-zA-Z0-9]/g, "")
                    : "";
                  const bucketKey = `${input.workspaceId}/${mediaId}${extension}`;
                  const stagingKey = `uploads/${crypto.randomUUID()}`;
                  const declaredSize = file.sizeBytes ?? MAX_IMPORT_BYTES;
                  const reservationId = yield* quota.reserveUpload({
                    workspaceId: input.workspaceId,
                    sizeBytes: declaredSize,
                    idempotencyKey: `media-upload:${mediaId}`,
                  });
                  const ticket = yield* r2.presignVerifiedPut(stagingKey, {
                    contentType: file.contentType || "application/octet-stream",
                    sizeBytes: file.sizeBytes,
                  });
                  yield* sql`INSERT INTO media (id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,width,height,duration_seconds,thumbnails,alt_text,status,upload_bucket_key,declared_size_bytes,upload_size_exact,upload_expires_at,storage_reservation_id)
              VALUES (${mediaId},${input.workspaceId},${bucketKey},${r2.publicUrl(bucketKey)},${mediaTypeFor(file.contentType)},${file.contentType || "application/octet-stream"},0,${file.width ?? null},${file.height ?? null},${file.durationSeconds ?? null},${JSON.stringify(file.thumbnails ?? [])}::jsonb,${file.altText ?? null},'pending',${stagingKey},${declaredSize},${file.sizeBytes !== undefined},${new Date(ticket.expiresAt)},${reservationId})`;
                  yield* jobs.enqueue({
                    workspaceId: input.workspaceId,
                    payload: { _tag: "RecoverMediaUpload", mediaId },
                    runAt: new Date(
                      new Date(ticket.expiresAt).getTime() + 120_000
                    ),
                    idempotencyKey: `recover-media-upload:${mediaId}`,
                    maxAttempts: 12,
                  });
                  outputs.push({
                    mediaId,
                    bucketKey,
                    uploadUrl: ticket.url,
                    uploadHeaders: ticket.headers,
                    expiresAt: ticket.expiresAt,
                  });
                }
                return outputs;
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
        }
      );
      const createUploads = Effect.fn("MediaService.createUploads")(
        (input: Parameters<MediaService["Service"]["createUploads"]>[0]) =>
          prepareUploads(input)
      );
      const complete = Effect.fn("MediaService.complete")(function* (input: {
        workspaceId: WorkspaceId;
        mediaIds: readonly string[];
      }) {
        for (const id of new Set(input.mediaIds)) {
          const rows = yield* sql<
            Record<string, unknown>
          >`SELECT * FROM media WHERE id=${id} AND workspace_id=${input.workspaceId} AND deleted_at IS NULL`.pipe(
            Effect.orDie
          );
          const initial = rows[0];
          if (!initial) {
            return yield* new NotFoundError({
              message: "Media not found",
              resource: "media",
            });
          }
          if (initial.status === "ready") {
            continue;
          }
          if (!initial.uploadBucketKey) {
            return yield* new ValidationError({
              message:
                "This upload started before the upload update. Start a new upload to continue.",
              issues: [{ path: "mediaIds", message: "Restart this upload" }],
            });
          }
          const metadata = initial.uploadEtag
            ? null
            : yield* r2.head(String(initial.uploadBucketKey));
          const selected = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* quota.requireActive(input.workspaceId);
                const locked = yield* sql<
                  Record<string, unknown>
                >`SELECT * FROM media WHERE id=${id} AND workspace_id=${input.workspaceId} AND deleted_at IS NULL FOR UPDATE`;
                const row = locked[0];
                if (!row) {
                  return yield* new NotFoundError({
                    message: "Media not found",
                    resource: "media",
                  });
                }
                if (row.status === "ready") {
                  return null;
                }
                if (row.status !== "pending") {
                  return yield* new ConflictError({
                    message:
                      "This upload is no longer pending. Start a new upload.",
                    resource: "media",
                  });
                }
                if (row.uploadEtag) {
                  return row;
                }
                const maximum = Number(row.declaredSizeBytes);
                if (
                  !(metadata?.etag && Number.isSafeInteger(metadata.size)) ||
                  metadata.size < 0 ||
                  metadata.size > maximum ||
                  (row.uploadSizeExact && metadata.size !== maximum) ||
                  metadata.contentType !== row.mimeType
                ) {
                  return yield* new ConflictError({
                    message:
                      "The uploaded object does not match its declared size or content type",
                    resource: "media",
                  });
                }
                let reservationId =
                  row.storageReservationId === null
                    ? null
                    : String(row.storageReservationId);
                if (metadata.size !== maximum) {
                  yield* quota.releaseUpload(reservationId);
                  reservationId = yield* quota.reserveUpload({
                    workspaceId: input.workspaceId,
                    sizeBytes: metadata.size,
                    idempotencyKey: `media-seal:${id}:${metadata.etag}`,
                  });
                }
                const updated = yield* sql<
                  Record<string, unknown>
                >`UPDATE media SET upload_etag=${metadata.etag},upload_size_bytes=${metadata.size},storage_reservation_id=${reservationId} WHERE id=${id} RETURNING *`;
                return updated[0]!;
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
          if (!selected) {
            continue;
          }
          yield* r2.sealUpload({
            sourceKey: String(selected.uploadBucketKey),
            destinationKey: String(selected.bucketKey),
            expectedETag: String(selected.uploadEtag),
            expectedSize: Number(selected.uploadSizeBytes),
            contentType: String(selected.mimeType),
          });
          yield* sql
            .withTransaction(
              Effect.gen(function* () {
                const account = yield* quota.lock(input.workspaceId);
                const locked = yield* sql<{
                  status: string;
                  deletedAt: Date | null;
                  uploadEtag: string | null;
                }>`SELECT status,deleted_at,upload_etag FROM media WHERE id=${id} AND workspace_id=${input.workspaceId} FOR UPDATE`;
                if (locked[0]?.status === "ready") {
                  return;
                }
                if (
                  !locked[0] ||
                  locked[0].deletedAt !== null ||
                  locked[0].status !== "pending" ||
                  locked[0].uploadEtag !== selected.uploadEtag
                ) {
                  return yield* new ConflictError({
                    message:
                      "This upload was cancelled before it could be finalized",
                    resource: "media",
                  });
                }
                yield* quota.commitUpload(
                  selected.storageReservationId === null
                    ? null
                    : String(selected.storageReservationId)
                );
                yield* sql`UPDATE media SET status='ready',size_bytes=${Number(selected.uploadSizeBytes)},media_type=${mediaTypeFor(String(selected.mimeType))} WHERE id=${id}`;
                yield* refreshAccountStorageUsage(account.accountId).pipe(
                  Effect.provideService(SqlClient.SqlClient, sql),
                  Effect.orDie
                );
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
        }
        const rows =
          input.mediaIds.length === 0
            ? []
            : yield* sql<
                Record<string, unknown>
              >`SELECT id,bucket_key,url,media_type,mime_type,size_bytes::text,width,height,duration_seconds,thumbnails,alt_text,status,created_at FROM media WHERE id IN ${sql.in(input.mediaIds)} AND workspace_id=${input.workspaceId}`.pipe(
                Effect.orDie
              );
        return rows.map(mediaRow);
      });
      const cleanupUpload = Effect.fn("MediaService.cleanupUpload")(function* (
        workspaceId: string,
        mediaId: string
      ) {
        const selected = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.lockForCleanup(workspaceId);
              const rows = yield* sql<
                Record<string, unknown>
              >`SELECT * FROM media WHERE id=${mediaId} AND workspace_id=${workspaceId} FOR UPDATE`;
              const row = rows[0];
              if (
                !row ||
                row.status === "ready" ||
                row.storageChargeReleasedAt !== null ||
                !row.uploadBucketKey
              ) {
                return null;
              }
              const deadline =
                new Date(row.uploadExpiresAt as Date).getTime() + 120_000;
              if (Date.now() < deadline) {
                return deadline;
              }
              yield* sql`UPDATE media SET status='failed',deleted_at=COALESCE(deleted_at,now()) WHERE id=${mediaId}`;
              return row;
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
        if (selected === null || typeof selected === "number") {
          return selected;
        }
        yield* r2.retireUpload(String(selected.bucketKey));
        yield* r2.retireUpload(String(selected.uploadBucketKey));
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const account = yield* quota.lockForCleanup(workspaceId);
              yield* quota.releaseUpload(
                selected.storageReservationId === null
                  ? null
                  : String(selected.storageReservationId)
              );
              yield* sql`UPDATE media SET storage_charge_released_at=COALESCE(storage_charge_released_at,now()) WHERE id=${mediaId}`;
              yield* refreshAccountStorageUsage(account.accountId).pipe(
                Effect.provideService(SqlClient.SqlClient, sql),
                Effect.orDie
              );
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
        return null;
      });
      const get = Effect.fn("MediaService.get")(function* (
        workspaceId: WorkspaceId,
        mediaId: string
      ) {
        const rows = yield* sql<
          Record<string, unknown>
        >`SELECT id, bucket_key, url, media_type, mime_type,
          size_bytes::text, width, height, duration_seconds, thumbnails, alt_text, status, created_at
          FROM media WHERE id = ${mediaId} AND workspace_id = ${workspaceId} AND deleted_at IS NULL`.pipe(
          Effect.orDie
        );
        if (!rows[0]) {
          return yield* new NotFoundError({
            message: "Media not found",
            resource: "media",
          });
        }
        return mediaRow(rows[0]);
      });
      const importFromUrl = Effect.fn("MediaService.importFromUrl")(
        function* (input: {
          workspaceId: WorkspaceId;
          url: string;
          filename?: string;
          altText?: string;
          idempotencyKey?: string;
        }) {
          if (input.idempotencyKey) {
            const claimed = yield* sql<{ idempotencyKey: string }>`
              INSERT INTO media_imports (workspace_id, idempotency_key)
              VALUES (${input.workspaceId}, ${input.idempotencyKey})
              ON CONFLICT (workspace_id, idempotency_key) DO UPDATE
                SET status = 'pending', error = NULL, updated_at = now()
                WHERE media_imports.status = 'failed'
                  OR media_imports.updated_at < now() - interval '5 minutes'
              RETURNING idempotency_key`.pipe(Effect.orDie);
            if (claimed.length === 0) {
              const existing = yield* sql<{
                mediaId: string | null;
                status: string;
              }>`SELECT media_id, status FROM media_imports
                WHERE workspace_id = ${input.workspaceId}
                  AND idempotency_key = ${input.idempotencyKey}`.pipe(
                Effect.orDie
              );
              if (existing[0]?.status === "completed" && existing[0].mediaId) {
                return yield* get(input.workspaceId, existing[0].mediaId).pipe(
                  Effect.mapError(
                    () =>
                      new ConflictError({
                        message: "The completed import media is unavailable",
                        resource: "media",
                      })
                  )
                );
              }
              return yield* new ConflictError({
                message: "An import with this idempotency key is in progress",
                resource: "media",
              });
            }
          }
          let sourceUrl: URL;
          try {
            sourceUrl = normalizeImportUrl(input.url);
          } catch (cause) {
            return yield* new ConflictError({
              message:
                cause instanceof Error ? cause.message : "Invalid media URL",
              resource: "media",
            });
          }
          const source = yield* Effect.tryPromise({
            try: async () => {
              let current = sourceUrl;
              for (let redirects = 0; redirects <= 4; redirects++) {
                await assertPublicResolution(current);
                const response = await fetch(current, {
                  redirect: "manual",
                  signal: AbortSignal.timeout(30_000),
                });
                if (response.status >= 300 && response.status < 400) {
                  const location = response.headers.get("location");
                  if (!(location && redirects < 4)) {
                    throw new Error("Media URL redirected too many times");
                  }
                  current = publicHttpsUrl(
                    new URL(location, current).toString()
                  );
                  continue;
                }
                if (!response.ok) {
                  throw new Error(`Media source returned ${response.status}`);
                }
                return response;
              }
              throw new Error("Media URL redirected too many times");
            },
            catch: (cause) =>
              new ConflictError({
                message:
                  cause instanceof Error
                    ? cause.message
                    : "Unable to download media",
                resource: "media",
              }),
          });
          const contentType =
            source.headers.get("content-type")?.split(";")[0] ?? "";
          if (
            !(
              contentType.startsWith("image/") ||
              contentType.startsWith("video/") ||
              contentType.startsWith("audio/") ||
              contentType === "application/pdf"
            )
          ) {
            return yield* new ConflictError({
              message: "Imported media must be an image, audio, video, or PDF",
              resource: "media",
            });
          }
          const contentLength = Number(
            source.headers.get("content-length") ?? 0
          );
          if (contentLength > MAX_IMPORT_BYTES) {
            return yield* new ConflictError({
              message: "Imported media exceeds the 250 MB limit",
              resource: "media",
            });
          }
          if (!source.body) {
            return yield* new ConflictError({
              message: "Media source returned an empty body",
              resource: "media",
            });
          }
          const filename =
            input.filename ??
            decodeURIComponent(sourceUrl.pathname.split("/").at(-1) || "media");
          const [upload] = yield* prepareUploads(
            {
              workspaceId: input.workspaceId,
              files: [
                {
                  filename,
                  contentType,
                  altText: input.altText,
                  ...(contentLength > 0 ? { sizeBytes: contentLength } : {}),
                },
              ],
            },
            true
          );
          if (input.idempotencyKey) {
            yield* sql`UPDATE media_imports SET media_id = ${upload.mediaId}
              WHERE workspace_id = ${input.workspaceId}
                AND idempotency_key = ${input.idempotencyKey}`.pipe(
              Effect.orDie
            );
          }
          let received = 0;
          const reader = source.body.getReader();
          const limited = new ReadableStream<Uint8Array>({
            async pull(controller) {
              const next = await reader.read();
              if (next.done) {
                controller.close();
                return;
              }
              received += next.value.byteLength;
              if (received > MAX_IMPORT_BYTES) {
                controller.error(new Error("Imported media exceeds 250 MB"));
                await reader.cancel();
                return;
              }
              controller.enqueue(next.value);
            },
            cancel: () => reader.cancel(),
          });
          const uploaded = yield* Effect.tryPromise({
            try: () =>
              fetch(upload.uploadUrl, {
                method: "PUT",
                headers: upload.uploadHeaders,
                body: limited,
                duplex: "half",
              } as RequestInit & { duplex: "half" }),
            catch: () =>
              new ConflictError({
                message: "Media upload failed",
                resource: "media",
              }),
          });
          if (!uploaded.ok) {
            return yield* new ConflictError({
              message: `Media upload returned ${uploaded.status}`,
              resource: "media",
            });
          }
          if (input.idempotencyKey) {
            yield* sql`UPDATE media SET import_key = ${input.idempotencyKey}
              WHERE id = ${upload.mediaId}`.pipe(Effect.orDie);
          }
          const completed = yield* complete({
            workspaceId: input.workspaceId,
            mediaIds: [upload.mediaId],
          }).pipe(
            Effect.mapError(
              (cause) =>
                new ConflictError({
                  message: cause.message,
                  resource: "media",
                })
            )
          );
          if (input.idempotencyKey) {
            yield* sql`UPDATE media_imports SET status = 'completed', error = NULL
              WHERE workspace_id = ${input.workspaceId}
                AND idempotency_key = ${input.idempotencyKey}`.pipe(
              Effect.orDie
            );
          }
          return completed[0] as MediaOutput;
        }
      );
      const remove = Effect.fn("MediaService.remove")(function* (
        workspaceId: WorkspaceId,
        mediaId: string
      ) {
        const rows = yield* sql<{
          id: string;
        }>`SELECT id FROM media WHERE id = ${mediaId}
          AND workspace_id = ${workspaceId} AND deleted_at IS NULL`.pipe(
          Effect.orDie
        );
        if (rows.length === 0) {
          return yield* new NotFoundError({
            message: "Media not found",
            resource: "media",
          });
        }
        yield* jobs.enqueue({
          workspaceId,
          payload: {
            _tag: "ReclaimMedia",
            mediaId: mediaId as typeof MediaId.Type,
          },
          runAt: new Date(),
          idempotencyKey: `reclaim-media:${mediaId}`,
        });
      });
      return MediaService.of({
        list,
        get,
        createUploads,
        cleanupUpload,
        complete,
        importFromUrl,
        remove,
      });
    })
  );
}
