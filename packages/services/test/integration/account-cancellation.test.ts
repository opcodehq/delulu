import { ConflictError } from "@delulu/contracts";
import {
  MediaId,
  MemberId,
  makeId,
  WorkspaceFileId,
  WorkspaceFileVersionId,
  WorkspaceId,
} from "@delulu/core";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { BillingOperationFailure } from "../../src/billing-operation";
import { BillingOwnerTransfers } from "../../src/billing-transfer";
import { CancellationService } from "../../src/cancellation";
import {
  CANCELLATION_CONFIRMATION,
  cancellationDeletionAt,
} from "../../src/cancellation-policy";
import { IdentityService } from "../../src/identity";
import { stopBillingAccountWorkspaceWork } from "../../src/subscription-access";
import { requireBillingAccountAuthority } from "../../src/workspace-billing";
import {
  accountFixture,
  cancellationApp,
  session,
} from "./account-cancellation-fixtures";
import { provisionPaidSubscription } from "./paid-subscription";

describe("account-owned cancellation and recovery", () => {
  it("isolates personal and two agency accounts and preserves the 60-day paid-term window", async () => {
    const { App } = cancellationApp();
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const cancellation = yield* CancellationService;
        const north = yield* cancellation.startAccount({
          billingAccountId: data.accountA,
          auth: session(data.owner.user.id),
          reason: "unused",
        });
        const personal = yield* cancellation.get(data.owner.user.id);
        const south = yield* cancellation.getAccount(
          data.accountB,
          session(data.owner.user.id)
        );
        expect(north.impact.workspaceNames).toEqual([
          "North Customer One",
          "North Customer Two",
        ]);
        expect(personal.impact.workspaceNames).toEqual(["Personal"]);
        expect(south.impact.workspaceNames).toEqual(["South Customer"]);
        expect(south.id).toBeNull();
        const scheduled = yield* cancellation.scheduleAccount({
          billingAccountId: data.accountA,
          auth: session(data.owner.user.id),
          requestId: north.id!,
          confirmation: CANCELLATION_CONFIRMATION,
        });
        expect(scheduled.status).toBe("scheduled");
        expect(scheduled.pendingOperation).toBeNull();
        expect(scheduled.dataDeletionAt).toBe(
          cancellationDeletionAt(
            new Date(scheduled.currentPeriodEnd!)
          ).toISOString()
        );
        expect(
          (yield* cancellation.getAccount(
            data.accountB,
            session(data.owner.user.id)
          )).status
        ).toBeNull();
        expect((yield* cancellation.get(data.owner.user.id)).status).toBeNull();
      }).pipe(Effect.provide(App))
    );
  });

  it("rechecks the actual financial principal at the claim after authority is revoked", async () => {
    let calls = 0;
    const { App } = cancellationApp({
      billing: {
        scheduleCancellation: () =>
          Effect.sync(() => {
            calls++;
            return {};
          }),
      },
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const cancellation = yield* CancellationService;
        const sql = yield* SqlClient.SqlClient;
        const auth = session(data.owner.user.id);
        const request = yield* cancellation.startAccount({
          billingAccountId: data.accountA,
          auth,
          reason: "unused",
        });
        yield* requireBillingAccountAuthority(auth, data.accountA);
        yield* sql`DELETE FROM billing_account_members WHERE billing_account_id = ${data.accountA} AND user_id = ${data.owner.user.id}`;
        const result = yield* cancellation
          .scheduleAccount({
            billingAccountId: data.accountA,
            auth,
            requestId: request.id!,
            confirmation: CANCELLATION_CONFIRMATION,
          })
          .pipe(Effect.result);
        expect(result._tag).toBe("Failure");
        expect(calls).toBe(0);
        expect(
          (yield* sql<{
            status: string;
            providerOperation: string | null;
          }>`SELECT status, provider_operation FROM cancellation_requests WHERE id = ${request.id}`)[0]
        ).toEqual({ status: "open", providerOperation: null });
      }).pipe(Effect.provide(App))
    );
  });

  it("releases account locks before a provider call and fences concurrent schedule, offer, undo and abandon", async () => {
    let entered!: () => void;
    let release!: () => void;
    const called = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const { App } = cancellationApp({
      billing: {
        scheduleCancellation: () =>
          Effect.promise(async () => {
            calls++;
            entered();
            await gate;
            return {};
          }),
      },
    });
    const prepared = await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const cancellation = yield* CancellationService;
        const request = yield* cancellation.startAccount({
          billingAccountId: data.accountA,
          auth: session(data.owner.user.id),
          reason: "unused",
        });
        return { ...data, request };
      }).pipe(Effect.provide(App))
    );
    const first = Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* CancellationService).scheduleAccount({
          billingAccountId: prepared.accountA,
          auth: session(prepared.owner.user.id),
          requestId: prepared.request.id!,
          confirmation: CANCELLATION_CONFIRMATION,
        });
      }).pipe(Effect.provide(App))
    );
    await called;
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const cancellation = yield* CancellationService;
          yield* sql
            .withTransaction(
              sql`SELECT id FROM billing_accounts WHERE id = ${prepared.accountA} FOR UPDATE`
            )
            .pipe(Effect.timeout("1 second"));
          const common = {
            billingAccountId: prepared.accountA,
            auth: session(prepared.owner.user.id),
            requestId: prepared.request.id!,
          };
          const outcomes = yield* Effect.all(
            [
              cancellation.scheduleAccount({
                ...common,
                confirmation: CANCELLATION_CONFIRMATION,
              }),
              cancellation.acceptOfferAccount(common),
              cancellation.reactivateAccount(common),
              cancellation.abandonAccount(common),
              cancellation.startAccount({
                billingAccountId: prepared.accountA,
                auth: session(prepared.owner.user.id),
                reason: "too_expensive",
              }),
            ].map((effect) => effect.pipe(Effect.result)),
            { concurrency: "unbounded" }
          );
          expect(
            outcomes.every(
              (result) =>
                result._tag === "Failure" &&
                result.failure._tag === "ConflictError"
            )
          ).toBe(true);
        }).pipe(Effect.provide(App))
      );
    } finally {
      release();
    }
    expect((await first).status).toBe("scheduled");
    expect(calls).toBe(1);
  });

  it("keeps a lost credit response blocked even after its claim ages, without granting a second offer", async () => {
    let calls = 0;
    const { App } = cancellationApp({
      billing: {
        creditWallet: () => {
          calls++;
          return Effect.fail(
            new BillingOperationFailure({
              message: "Response lost",
              outcome: "unknown",
            })
          );
        },
      },
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const cancellation = yield* CancellationService;
        const sql = yield* SqlClient.SqlClient;
        const request = yield* cancellation.startAccount({
          billingAccountId: data.accountA,
          auth: session(data.owner.user.id),
          reason: "too_expensive",
        });
        const input = {
          billingAccountId: data.accountA,
          auth: session(data.owner.user.id),
          requestId: request.id!,
        };
        expect(
          (yield* cancellation.acceptOfferAccount(input).pipe(Effect.result))
            ._tag
        ).toBe("Failure");
        yield* sql`UPDATE cancellation_requests SET operation_started_at = now() - interval '100 days' WHERE id = ${request.id}`;
        const retry = yield* cancellation
          .acceptOfferAccount(input)
          .pipe(Effect.result);
        const abandon = yield* cancellation
          .abandonAccount(input)
          .pipe(Effect.result);
        expect(retry._tag).toBe("Failure");
        expect(abandon._tag).toBe("Failure");
        const view = yield* cancellation.getAccount(
          data.accountA,
          session(data.owner.user.id)
        );
        expect(view.pendingOperation?.kind).toBe("offer");
        expect(view.canOfferSave).toBe(false);
        expect(calls).toBe(1);
      }).pipe(Effect.provide(App))
    );
  });

  it("releases only a definitively rejected provider operation and retries the same offer safely", async () => {
    let calls = 0;
    const { App } = cancellationApp({
      billing: {
        creditWallet: () =>
          ++calls === 1
            ? Effect.fail(
                new BillingOperationFailure({
                  message: "Rejected",
                  outcome: "rejected",
                })
              )
            : Effect.void,
      },
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const cancellation = yield* CancellationService;
        const request = yield* cancellation.startAccount({
          billingAccountId: data.accountA,
          auth: session(data.owner.user.id),
          reason: "too_expensive",
        });
        const input = {
          billingAccountId: data.accountA,
          auth: session(data.owner.user.id),
          requestId: request.id!,
        };
        yield* cancellation.acceptOfferAccount(input).pipe(Effect.result);
        expect(
          (yield* cancellation.getAccount(
            data.accountA,
            session(data.owner.user.id)
          )).pendingOperation
        ).toBeNull();
        expect((yield* cancellation.acceptOfferAccount(input)).status).toBe(
          "offer_accepted"
        );
        expect(calls).toBe(2);
      }).pipe(Effect.provide(App))
    );
  });

  it("allows recovery before the deadline and refuses to claim restored data after purge begins", async () => {
    const { App } = cancellationApp();
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const cancellation = yield* CancellationService;
        const sql = yield* SqlClient.SqlClient;
        const request = yield* cancellation.startAccount({
          billingAccountId: data.accountA,
          auth: session(data.owner.user.id),
          reason: "unused",
        });
        yield* sql`UPDATE cancellation_requests SET status = 'effective', scheduled_for = now() - interval '1 day', data_deletion_at = now() + interval '59 days' WHERE id = ${request.id}`;
        yield* sql`UPDATE subscriptions SET status = 'cancelled' WHERE billing_account_id = ${data.accountA}`;
        expect(
          (yield* cancellation.reactivateAccount({
            billingAccountId: data.accountA,
            auth: session(data.owner.user.id),
            requestId: request.id!,
          })).status
        ).toBe("effective");
        yield* sql`UPDATE cancellation_requests SET status = 'deleting' WHERE id = ${request.id}`;
        const rejected = yield* cancellation
          .reactivateAccount({
            billingAccountId: data.accountA,
            auth: session(data.owner.user.id),
            requestId: request.id!,
          })
          .pipe(Effect.result);
        expect(rejected._tag).toBe("Failure");
        expect(
          (yield* cancellation.getAccount(
            data.accountB,
            session(data.owner.user.id)
          )).status
        ).toBeNull();
      }).pipe(Effect.provide(App))
    );
  });

  it("purges all owned object versions with retry and preserves other accounts and unbound credentials", async () => {
    const deleted: string[] = [];
    let fail = true;
    const { App } = cancellationApp({
      remove: (key) =>
        key.endsWith("media") && fail
          ? Effect.fail(
              new ConflictError({ resource: "storage", message: "Unavailable" })
            )
          : Effect.sync(() => {
              deleted.push(key);
            }),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const cancellation = yield* CancellationService;
        const sql = yield* SqlClient.SqlClient;
        const mediaA = makeId(MediaId);
        const mediaB = makeId(MediaId);
        const file = makeId(WorkspaceFileId);
        const version = makeId(WorkspaceFileVersionId);
        const key = crypto.randomUUID();
        yield* sql`INSERT INTO media (id, workspace_id, bucket_key, url, media_type, mime_type, size_bytes, status) VALUES (${mediaA}, ${data.workspaceA}, ${`${key}/north-media`}, 'https://example.test/a', 'image', 'image/png', 1, 'ready'), (${mediaB}, ${data.workspaceB}, ${`${key}/south-media`}, 'https://example.test/b', 'image', 'image/png', 1, 'ready')`;
        yield* sql`INSERT INTO workspace_files (id, workspace_id, owner_user_id, logical_path, filename, visibility, source, status) VALUES (${file}, ${data.workspaceA}, ${data.clientA.user.id}, '/note.txt', 'note.txt', 'workspace', 'upload', 'available')`;
        yield* sql`INSERT INTO workspace_file_versions (id, file_id, version, bucket_key, mime_type, size_bytes, sha256, created_by_user_id) VALUES (${version}, ${file}, 1, ${`${key}/north-file`}, 'text/plain', 1, ${"a".repeat(64)}, ${data.clientA.user.id})`;
        yield* sql`UPDATE workspace_files SET current_version_id = ${version} WHERE id = ${file}`;
        const oauthClient = `client-${key}`;
        const grant = `grant-${key}`;
        yield* sql`INSERT INTO oauth_clients (id, client_id, name) VALUES (${oauthClient}, ${oauthClient}, 'Retention fixture')`;
        yield* sql`INSERT INTO oauth_grants (id, user_id, client_id) VALUES (${grant}, ${data.owner.user.id}, ${oauthClient})`;
        for (const [suffix, workspaceId] of [
          ["north", data.workspaceA],
          ["south", data.workspaceB],
          ["unbound", null],
        ] as const) {
          yield* sql`INSERT INTO oauth_refresh_tokens (id, token_hash, grant_id, user_id, client_id, family_id, expires_at, workspace_id) VALUES (${`${key}-${suffix}`}, ${`${key}-${suffix}`}, ${grant}, ${data.owner.user.id}, ${oauthClient}, ${`${key}-${suffix}`}, now() + interval '1 day', ${workspaceId})`;
        }
        const request = yield* cancellation.startAccount({
          billingAccountId: data.accountA,
          auth: session(data.owner.user.id),
          reason: "unused",
        });
        yield* sql`UPDATE cancellation_requests SET status = 'effective', scheduled_for = now() - interval '61 days', data_deletion_at = now() - interval '1 day' WHERE id = ${request.id}`;
        yield* sql`UPDATE subscriptions SET status = 'cancelled' WHERE billing_account_id = ${data.accountA}`;
        expect(yield* cancellation.runRetention(request.id!)).not.toBeNull();
        expect(
          (yield* sql`SELECT id FROM workspaces WHERE id = ${data.workspaceA}`)
            .length
        ).toBe(1);
        fail = false;
        yield* cancellation.runRetention(request.id!);
        yield* cancellation.runRetention(request.id!);
        expect(
          (yield* sql`SELECT id FROM workspaces WHERE billing_account_id = ${data.accountA}`)
            .length
        ).toBe(0);
        expect(
          (yield* sql`SELECT id FROM workspaces WHERE id = ${data.workspaceB}`)
            .length
        ).toBe(1);
        expect(
          (yield* sql`SELECT id FROM workspaces WHERE id = ${data.owner.personalWorkspace!.id}`)
            .length
        ).toBe(1);
        expect(deleted).toEqual(
          expect.arrayContaining([`${key}/north-file`, `${key}/north-media`])
        );
        expect(deleted).not.toContain(`${key}/south-media`);
        const tokens = yield* sql<{
          id: string;
        }>`SELECT id FROM oauth_refresh_tokens WHERE grant_id = ${grant}`;
        expect(tokens.map((row) => row.id).sort()).toEqual(
          [`${key}-south`, `${key}-unbound`].sort()
        );
        expect(
          (yield* sql<{
            revokedAt: Date | null;
          }>`SELECT revoked_at FROM oauth_grants WHERE id = ${grant}`)[0]
            ?.revokedAt
        ).toBeNull();
        const fresh = makeId(WorkspaceId);
        yield* sql`INSERT INTO workspaces (id, name, agency_id, billing_account_id, billing_owner_user_id, is_personal) VALUES (${fresh}, 'Fresh setup', ${data.agencyA.id}, ${data.accountA}, NULL, false)`;
        yield* sql`UPDATE subscriptions SET provider_subscription_id = ${`fresh-${key}`}, status = 'active' WHERE billing_account_id = ${data.accountA}`;
        yield* cancellation.runRetention(request.id!);
        expect(
          (yield* sql`SELECT id FROM workspaces WHERE id = ${fresh}`).length
        ).toBe(1);
        expect(
          (yield* cancellation.getAccount(
            data.accountA,
            session(data.owner.user.id)
          )).status
        ).toBeNull();
      }).pipe(Effect.provide(App))
    );
  });

  it("suppresses automatic personal recreation during deletion and permits a new empty setup afterwards", async () => {
    const { App } = cancellationApp();
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const cancellation = yield* CancellationService;
        const identity = yield* IdentityService;
        const sql = yield* SqlClient.SqlClient;
        const request = yield* cancellation.start({
          billingOwnerUserId: data.owner.user.id,
          reason: "unused",
        });
        yield* sql`UPDATE cancellation_requests SET status = 'deleting', data_deletion_at = now() - interval '1 day' WHERE id = ${request.id}`;
        yield* sql`DELETE FROM workspaces WHERE id = ${data.owner.personalWorkspace!.id}`;
        expect(
          (yield* identity.resolveById(data.owner.user.id)).personalWorkspace
        ).toBeNull();
        yield* sql`UPDATE cancellation_requests SET status = 'deleted' WHERE id = ${request.id}`;
        expect(
          (yield* identity.resolveById(data.owner.user.id)).personalWorkspace
        ).not.toBeNull();
      }).pipe(Effect.provide(App))
    );
  });
  it("retires both modern object identities and keeps metadata until every fence is confirmed", async () => {
    const fences: string[] = [];
    let unavailable = true;
    const { App, removed } = cancellationApp({
      retireUpload: (key) =>
        key.endsWith("final") && unavailable
          ? Effect.fail(
              new ConflictError({
                resource: "storage",
                message: "No confirmed fence",
              })
            )
          : Effect.sync(() => {
              fences.push(key);
            }),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const sql = yield* SqlClient.SqlClient;
        const cancellation = yield* CancellationService;
        const id = makeId(MediaId);
        const key = crypto.randomUUID();
        const hold = crypto.randomUUID();
        const usage = (accountId: string) =>
          sql<{
            social: number;
            storage: number;
            posts: number;
            transcriptions: number;
            api: number;
            dm: number;
          }>`SELECT social_accounts::integer AS social, media_storage_bytes::integer AS storage, monthly_posts::integer AS posts, transcriptions_used::integer AS transcriptions, api_requests_per_month::integer AS api, dms_sent::integer AS dm FROM subscriptions WHERE billing_account_id = ${accountId}`;
        yield* sql`UPDATE subscriptions SET social_accounts = 5, media_storage_bytes = 100, monthly_posts = 6, transcriptions_used = 7, api_requests_per_month = 8, dms_sent = 9 WHERE billing_account_id = ${data.accountA}`;
        yield* sql`UPDATE subscriptions SET social_accounts = 2, media_storage_bytes = 200, monthly_posts = 3, transcriptions_used = 4 WHERE billing_account_id = ${data.accountB}`;
        yield* sql`INSERT INTO quota_reservations(id,billing_account_id,billing_owner_user_id,workspace_id,resource,amount,idempotency_key,expires_at,hold_until_settled) VALUES(${hold},${data.accountA},NULL,${data.workspaceA},'mediaStorageBytes',100,${hold},now()-interval '1 day',true)`;
        yield* sql`INSERT INTO media(id,workspace_id,bucket_key,upload_bucket_key,url,media_type,mime_type,size_bytes,status,storage_reservation_id) VALUES(${id},${data.workspaceA},${`${key}/final`},${`${key}/staging`},'https://example.test/object','image','image/png',1,'pending',${hold})`;
        const request = yield* cancellation.startAccount({
          billingAccountId: data.accountA,
          auth: session(data.owner.user.id),
          reason: "unused",
        });
        yield* sql`UPDATE cancellation_requests SET status='effective',data_deletion_at=now()-interval '1 day' WHERE id=${request.id}`;
        yield* sql`UPDATE subscriptions SET status='cancelled' WHERE billing_account_id=${data.accountA}`;
        yield* cancellation.runRetention(request.id!);
        expect((yield* sql`SELECT id FROM media WHERE id=${id}`).length).toBe(
          1
        );
        expect(
          (yield* sql`SELECT id FROM workspaces WHERE id=${data.workspaceA}`)
            .length
        ).toBe(1);
        expect((yield* usage(data.accountA))[0]).toEqual({
          social: 5,
          storage: 100,
          posts: 6,
          transcriptions: 7,
          api: 8,
          dm: 9,
        });
        expect(
          (yield* sql`SELECT id FROM quota_reservations WHERE id = ${hold}`)
            .length
        ).toBe(1);
        unavailable = false;
        yield* cancellation.runRetention(request.id!);
        yield* cancellation.runRetention(request.id!);
        expect(
          (yield* sql`SELECT id FROM workspaces WHERE id=${data.workspaceA}`)
            .length
        ).toBe(0);
        expect(fences).toEqual([
          `${key}/staging`,
          `${key}/staging`,
          `${key}/final`,
        ]);
        expect(removed).toEqual([]);
        expect((yield* usage(data.accountA))[0]).toEqual({
          social: 0,
          storage: 0,
          posts: 0,
          transcriptions: 0,
          api: 8,
          dm: 9,
        });
        expect(
          (yield* sql`SELECT id FROM quota_reservations WHERE billing_account_id = ${data.accountA}`)
            .length
        ).toBe(0);
        expect((yield* usage(data.accountB))[0]).toMatchObject({
          social: 2,
          storage: 200,
          posts: 3,
          transcriptions: 4,
        });
        const fresh = makeId(WorkspaceId);
        yield* sql`UPDATE subscriptions SET status = 'active', provider_subscription_id = ${`fresh-${key}`}, social_accounts = 1, media_storage_bytes = 11, monthly_posts = 1, transcriptions_used = 1 WHERE billing_account_id = ${data.accountA}`;
        yield* sql`INSERT INTO workspaces(id,name,agency_id,billing_account_id,billing_owner_user_id,is_personal) VALUES(${fresh},'Fresh customer',${data.agencyA.id},${data.accountA},NULL,false)`;
        yield* cancellation.runRetention(request.id!);
        expect((yield* usage(data.accountA))[0]).toMatchObject({
          social: 1,
          storage: 11,
          posts: 1,
          transcriptions: 1,
        });
        expect(
          (yield* sql`SELECT id FROM workspaces WHERE id = ${fresh}`).length
        ).toBe(1);
        expect(
          (yield* cancellation.getAccount(
            data.accountA,
            session(data.owner.user.id)
          )).status
        ).toBeNull();
        expect(
          (yield* sql`SELECT id FROM workspaces WHERE id=${data.workspaceB}`)
            .length
        ).toBe(1);
      }).pipe(Effect.provide(App))
    );
  });

  it("blocks cancellation while an account checkout outcome is unresolved, regardless of expiry", async () => {
    const { App } = cancellationApp();
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const sql = yield* SqlClient.SqlClient;
        const cancellation = yield* CancellationService;
        yield* sql`INSERT INTO billing_checkout_intents(id,billing_account_id,requested_by_user_id,idempotency_key,plan,billing_interval,currency,provider_operation_token,provider_operation_started_at,expires_at) VALUES(${crypto.randomUUID()},${data.accountA},${data.owner.user.id},${crypto.randomUUID()},'VIBE','MONTHLY','USD',${crypto.randomUUID()}::uuid,now()-interval '100 days',now()-interval '99 days')`;
        expect(
          (yield* cancellation
            .startAccount({
              billingAccountId: data.accountA,
              auth: session(data.owner.user.id),
              reason: "unused",
            })
            .pipe(Effect.result))._tag
        ).toBe("Failure");
        expect(
          (yield* cancellation.getAccount(
            data.accountA,
            session(data.owner.user.id)
          )).pendingOperation?.kind
        ).toBe("checkout");
        expect(
          (yield* cancellation.startAccount({
            billingAccountId: data.accountB,
            auth: session(data.owner.user.id),
            reason: "unused",
          })).id
        ).not.toBeNull();
      }).pipe(Effect.provide(App))
    );
  });

  it("rejects a billing transfer while the source purge is actually deleting its object", async () => {
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { App } = cancellationApp({
      remove: () =>
        Effect.promise(async () => {
          entered();
          await gate;
        }),
    });
    const prepared = await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const sql = yield* SqlClient.SqlClient;
        const transfers = yield* BillingOwnerTransfers;
        const cancellation = yield* CancellationService;
        const workspaceId = data.owner.personalWorkspace!.id;
        yield* provisionPaidSubscription(data.clientA.user.id, "VIBE");
        yield* sql`INSERT INTO workspace_members(id,workspace_id,user_id,role) VALUES(${makeId(MemberId)},${workspaceId},${data.clientA.user.id},'admin')`;
        const transfer = yield* transfers.request({
          workspaceId,
          actorUserId: data.owner.user.id,
          actorRole: "owner",
          toUserId: data.clientA.user.id,
        });
        yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status) VALUES(${makeId(MediaId)},${workspaceId},${crypto.randomUUID()},'https://example.test/object','image','image/png',1,'ready')`;
        const request = yield* cancellation.start({
          billingOwnerUserId: data.owner.user.id,
          reason: "unused",
        });
        yield* sql`UPDATE cancellation_requests SET status='effective',data_deletion_at=now()-interval '1 day' WHERE id=${request.id}`;
        yield* sql`UPDATE subscriptions SET status='cancelled' WHERE billing_account_id=${data.personalAccount}`;
        return { ...data, workspaceId, transfer, request };
      }).pipe(Effect.provide(App))
    );
    const purging = Effect.runPromise(
      Effect.gen(function* () {
        yield* (yield* CancellationService).runRetention(prepared.request.id!);
      }).pipe(Effect.provide(App))
    );
    await started;
    try {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          return yield* (yield* BillingOwnerTransfers)
            .accept({
              workspaceId: prepared.workspaceId,
              transferId: prepared.transfer.id,
              actorUserId: prepared.clientA.user.id,
            })
            .pipe(Effect.result);
        }).pipe(Effect.provide(App), Effect.timeout("2 seconds"))
      );
      expect(result._tag).toBe("Failure");
    } finally {
      release();
      await purging;
    }
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(
          (yield* sql<{
            billingAccountId: string;
          }>`SELECT billing_account_id FROM workspaces WHERE id=${prepared.workspaceId}`)[0]
            ?.billingAccountId
        ).toBe(prepared.personalAccount);
        expect(
          (yield* sql`SELECT id FROM workspaces WHERE id=${prepared.clientA.personalWorkspace!.id}`)
            .length
        ).toBe(1);
      }).pipe(Effect.provide(App))
    );
  });
  it("stops only owned queued article work and preserves uncertainty for an in-flight publication", async () => {
    const { App } = cancellationApp();
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const sql = yield* SqlClient.SqlClient;
        const ids: string[] = [];
        for (const [workspaceId, status] of [
          [data.workspaceA, "queued"],
          [data.workspaceA, "running"],
          [data.workspaceB, "queued"],
        ] as const) {
          const article = crypto.randomUUID();
          const revision = crypto.randomUUID();
          const connection = crypto.randomUUID();
          const publication = crypto.randomUUID();
          ids.push(publication);
          yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* sql`INSERT INTO cms_connections(id,workspace_id,provider,name,site_url,encrypted_credentials,can_publish) VALUES(${connection},${workspaceId},'wordpress_self_hosted','Fixture',${`https://${connection}.example.test`},'encrypted-fixture',true)`;
              yield* sql`INSERT INTO articles(id,workspace_id,draft_revision_id,draft_version,creation_key,created_by_user_id) VALUES(${article},${workspaceId},${revision},1,${article},${data.owner.user.id})`;
              yield* sql`INSERT INTO article_revisions(id,article_id,revision_number,content,created_by_user_id) VALUES(${revision},${article},1,'{}'::jsonb,${data.owner.user.id})`;
              yield* sql`INSERT INTO article_publications(id,workspace_id,article_id,connection_id,revision_id,operation,options,idempotency_key,request_fingerprint,status,scheduled_at,created_by_user_id) VALUES(${publication},${workspaceId},${article},${connection},${revision},'create','{}'::jsonb,${publication},'fixture',${status},now(),${data.owner.user.id})`;
            })
          );
        }
        yield* stopBillingAccountWorkspaceWork(data.accountA);
        const statuses = yield* sql<{
          id: string;
          status: string;
        }>`SELECT id,status FROM article_publications WHERE id IN ${sql.in(ids)}`;
        expect(
          ids.map((id) => statuses.find((row) => row.id === id)!.status)
        ).toEqual(["cancelled", "unknown", "queued"]);
      }).pipe(Effect.provide(App))
    );
  });

  it("preserves original financial holds when a workspace transfer is attempted", async () => {
    const { App } = cancellationApp();
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const sql = yield* SqlClient.SqlClient;
        const transfers = yield* BillingOwnerTransfers;
        const workspaceId = data.owner.personalWorkspace!.id;
        yield* provisionPaidSubscription(data.clientA.user.id, "VIBE");
        yield* sql`INSERT INTO workspace_members(id,workspace_id,user_id,role) VALUES(${makeId(MemberId)},${workspaceId},${data.clientA.user.id},'admin')`;
        const transfer = yield* transfers.request({
          workspaceId,
          actorUserId: data.owner.user.id,
          actorRole: "owner",
          toUserId: data.clientA.user.id,
        });
        const hold = crypto.randomUUID();
        yield* sql`INSERT INTO quota_reservations(id,billing_account_id,billing_owner_user_id,workspace_id,resource,amount,idempotency_key,expires_at,hold_until_settled) VALUES(${hold},${data.personalAccount},${data.owner.user.id},${workspaceId},'dmsSent',1,${hold},now()-interval '100 days',true)`;
        expect(
          (yield* transfers
            .accept({
              workspaceId,
              transferId: transfer.id,
              actorUserId: data.clientA.user.id,
            })
            .pipe(Effect.result))._tag
        ).toBe("Failure");
        expect(
          (yield* sql<{
            billingAccountId: string;
          }>`SELECT billing_account_id FROM quota_reservations WHERE id=${hold}`)[0]
            ?.billingAccountId
        ).toBe(data.personalAccount);
        expect(
          (yield* sql<{
            billingAccountId: string;
          }>`SELECT billing_account_id FROM workspaces WHERE id=${workspaceId}`)[0]
            ?.billingAccountId
        ).toBe(data.personalAccount);
      }).pipe(Effect.provide(App))
    );
  });
});
