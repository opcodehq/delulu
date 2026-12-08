import type { PostWrite } from "@delulu/contracts";
import {
  type AuthContext,
  ConnectionId,
  MemberId,
  makeId,
  makeTokenCipher,
  PostGroupId,
  TokenCipher,
  WorkspaceId,
} from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { AgencyService } from "../../src/agency";
import { AutomationKvService } from "../../src/automation-kv";
import {
  ConnectionStateConfig,
  ConnectionStateService,
  ConnectionsService,
} from "../../src/connections";
import { DeploymentConfig } from "../../src/deployment";
import { EntitlementPolicy } from "../../src/entitlements";
import { IdentityService } from "../../src/identity";
import { LifecycleService } from "../../src/lifecycle";
import { MembershipService } from "../../src/membership";
import { PostService } from "../../src/posts";
import { QuotaGuard } from "../../src/quota";
import { PooledQuotaReservations } from "../../src/quota-reservations";
import { resolveBillingAccount } from "../../src/workspace-billing";
import { provisionPaidSubscription } from "./paid-subscription";
import { productTestAuthConfig, productTestJobs } from "./product-policy";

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
  Layer.provide([productTestAuthConfig, policy, reservations])
);
const connections = ConnectionsService.layer.pipe(
  Layer.provide([
    quota,
    ConnectionStateService.layer.pipe(
      Layer.provide(
        Layer.succeed(ConnectionStateConfig, { secret: "quota-test-secret" })
      )
    ),
    Layer.succeed(
      TokenCipher,
      TokenCipher.of(makeTokenCipher("quota-test-cipher"))
    ),
    AutomationKvService.memoryLayer(),
    Layer.succeed(
      LifecycleService,
      LifecycleService.of({
        record: () => Effect.void,
        syncWorkspace: () => Effect.void,
        runScheduled: () => Effect.succeed(null),
      })
    ),
  ])
);
const app = Layer.mergeAll(
  IdentityService.layer,
  AgencyService.layer,
  MembershipService.layer,
  reservations,
  quota,
  connections,
  PostService.layer.pipe(Layer.provide([quota, productTestJobs]))
).pipe(Layer.provideMerge(Pg));
const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | IdentityService
    | AgencyService
    | MembershipService
    | PooledQuotaReservations
    | QuotaGuard
    | ConnectionsService
    | PostService
    | SqlClient.SqlClient
  >
) => Effect.runPromise(effect.pipe(Effect.provide(app)));
const session = (userId: AuthContext["userId"]): AuthContext => ({
  userId,
  credential: "session",
  scopes: "full",
});
const ownerFixture = Effect.gen(function* () {
  const owner = yield* (yield* IdentityService).resolve({
    sub: crypto.randomUUID(),
  });
  return {
    owner,
    workspaceId: owner.personalWorkspace!.id,
    auth: session(owner.user.id),
  };
});

describe("account-scoped product quota admission", () => {
  it("allows exactly one concurrent FREE setup destination before personal checkout", async () => {
    await run(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const service = yield* ConnectionsService;
        const sql = yield* SqlClient.SqlClient;
        const outcomes = yield* Effect.all(
          Array.from({ length: 8 }, () =>
            service
              .upsertFromOAuth(f.workspaceId, {
                socialType: "INSTAGRAM",
                profileId: crypto.randomUUID(),
                accessToken: "test-secret",
              })
              .pipe(Effect.result)
          ),
          { concurrency: "unbounded" }
        );
        expect(outcomes.filter((item) => item._tag === "Success")).toHaveLength(
          1
        );
        expect(outcomes.filter((item) => item._tag === "Failure")).toHaveLength(
          7
        );
        const rows = yield* sql<{
          count: string;
        }>`SELECT count(*)::text AS count FROM active_connections WHERE workspace_id=${f.workspaceId}`;
        expect(rows[0]?.count).toBe("1");
      })
    );
  });

  it("counts net new destinations once, reconnects in place and refunds capacity on disconnect", async () => {
    await run(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const service = yield* ConnectionsService;
        const sql = yield* SqlClient.SqlClient;
        yield* provisionPaidSubscription(f.owner.user.id, "ECHO");
        const profileId = crypto.randomUUID();
        const input = {
          socialType: "INSTAGRAM" as const,
          profileId,
          accessToken: "test-secret",
        };
        yield* service.upsertFromOAuth(f.workspaceId, input);
        yield* service.upsertFromOAuth(f.workspaceId, {
          ...input,
          accessToken: "rotated-secret",
        });
        const rows = yield* sql<{
          id: string;
        }>`SELECT id FROM connections WHERE workspace_id=${f.workspaceId}`;
        expect(rows).toHaveLength(1);
        expect(
          (yield* sql<{
            socialAccounts: string;
          }>`SELECT social_accounts::text FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.socialAccounts
        ).toBe("1");
        yield* service.remove(f.workspaceId, rows[0]!.id);
        expect(
          (yield* sql<{
            socialAccounts: string;
          }>`SELECT social_accounts::text FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.socialAccounts
        ).toBe("0");
        yield* service.upsertFromOAuth(f.workspaceId, input);
        expect(
          (yield* sql<{
            id: string;
          }>`SELECT id FROM active_connections WHERE workspace_id=${f.workspaceId}`)[0]
            ?.id
        ).toBe(rows[0]!.id);
        expect(
          (yield* sql<{
            socialAccounts: string;
          }>`SELECT social_accounts::text FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.socialAccounts
        ).toBe("1");
      })
    );
  });

  it("admits the actual final post at the plan boundary and leaves no rows for losing attempts", async () => {
    await run(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const posts = yield* PostService;
        const sql = yield* SqlClient.SqlClient;
        yield* provisionPaidSubscription(f.owner.user.id, "ECHO");
        yield* sql`UPDATE subscriptions SET monthly_posts=149 WHERE billing_owner_user_id=${f.owner.user.id}`;
        const members = yield* sql<{
          id: string;
        }>`SELECT id FROM workspace_members WHERE workspace_id=${f.workspaceId}`;
        const value: typeof PostWrite.Type = {
          groups: [
            {
              id: makeId(PostGroupId),
              isDefault: true,
              segments: [{ text: "A draft", media: [] }],
            },
          ],
          targets: [],
          intent: "draft",
        };
        const outcomes = yield* Effect.all(
          Array.from({ length: 10 }, () =>
            posts
              .create({
                workspaceId: f.workspaceId,
                actor: { memberId: members[0]!.id, role: "owner" },
                value,
              })
              .pipe(Effect.result)
          ),
          { concurrency: "unbounded" }
        );
        expect(outcomes.filter((item) => item._tag === "Success")).toHaveLength(
          1
        );
        expect(
          (yield* sql<{
            count: string;
          }>`SELECT count(*)::text AS count FROM posts WHERE workspace_id=${f.workspaceId}`)[0]
            ?.count
        ).toBe("1");
        expect(
          (yield* sql<{
            monthlyPosts: string;
          }>`SELECT monthly_posts::text FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.monthlyPosts
        ).toBe("150");
        expect(
          (yield* sql<{
            count: string;
          }>`SELECT count(*)::text AS count FROM quota_reservations WHERE workspace_id=${f.workspaceId} AND resource='monthlyPosts'`)[0]
            ?.count
        ).toBe("1");
      })
    );
  });

  it("binds post submission retries to their complete original intent and charges one authored item", async () => {
    await run(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const posts = yield* PostService;
        const sql = yield* SqlClient.SqlClient;
        yield* provisionPaidSubscription(f.owner.user.id);
        const members = yield* sql<{
          id: string;
        }>`SELECT id FROM workspace_members WHERE workspace_id=${f.workspaceId}`;
        const value: typeof PostWrite.Type = {
          groups: [
            {
              id: makeId(PostGroupId),
              isDefault: true,
              segments: [{ text: "Original", media: [] }],
            },
          ],
          targets: [],
          intent: "draft",
          externalSubmissionId: crypto.randomUUID(),
        };
        const input = {
          workspaceId: f.workspaceId,
          actor: { memberId: members[0]!.id, role: "owner" as const },
          value,
        };
        const first = yield* posts.create(input);
        const retry = yield* posts.create(input);
        expect(retry.id).toBe(first.id);
        const changed = yield* posts
          .create({ ...input, value: { ...value, submitForReview: true } })
          .pipe(Effect.result);
        expect(changed._tag).toBe("Failure");
        if (changed._tag === "Failure") {
          expect(changed.failure._tag).toBe("ConflictError");
        }
        expect(
          (yield* sql<{
            monthlyPosts: string;
          }>`SELECT monthly_posts::text FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.monthlyPosts
        ).toBe("1");
        yield* posts.update({
          ...input,
          postId: first.id,
          value: {
            ...value,
            expectedDraftVersion: first.draftVersion,
            groups: [
              {
                ...value.groups[0]!,
                segments: [{ text: "New draft", media: [] }],
              },
            ],
          },
        });
        expect(
          (yield* sql<{
            monthlyPosts: string;
          }>`SELECT monthly_posts::text FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.monthlyPosts
        ).toBe("1");
      })
    );
  });

  it("scopes replay keys to authoritative accounts and rejects payer/workspace/payload substitution", async () => {
    await run(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const other = yield* ownerFixture;
        const service = yield* PooledQuotaReservations;
        yield* provisionPaidSubscription(f.owner.user.id);
        yield* provisionPaidSubscription(other.owner.user.id);
        const key = crypto.randomUUID();
        const input = {
          id: crypto.randomUUID(),
          workspaceId: f.workspaceId,
          resource: "monthlyPosts" as const,
          amount: 1,
          idempotencyKey: key,
        };
        const first = yield* service.reserve(input);
        expect(
          (yield* service.reserve({ ...input, id: crypto.randomUUID() })).id
        ).toBe(first.id);
        expect(
          (yield* service
            .reserve({ ...input, id: crypto.randomUUID(), amount: 2 })
            .pipe(Effect.flip))._tag
        ).toBe("BillingStateError");
        expect(
          (yield* service
            .reserve({
              ...input,
              id: crypto.randomUUID(),
              billingOwnerUserId: other.owner.user.id,
            })
            .pipe(Effect.flip))._tag
        ).toBe("BillingStateError");
        expect(
          (yield* service.reserve({
            ...input,
            id: crypto.randomUUID(),
            workspaceId: other.workspaceId,
          })).id
        ).not.toBe(first.id);
      })
    );
  });

  it("retains uncertain external reservations past TTL and never bills a new period for an old held attempt", async () => {
    await run(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const service = yield* PooledQuotaReservations;
        const sql = yield* SqlClient.SqlClient;
        yield* provisionPaidSubscription(f.owner.user.id);
        const held = yield* service.reserve({
          id: crypto.randomUUID(),
          workspaceId: f.workspaceId,
          resource: "dmsSent",
          amount: 1,
          idempotencyKey: crypto.randomUUID(),
          holdUntilSettled: true,
        });
        yield* sql`UPDATE quota_reservations SET expires_at=now()-interval '1 day',billing_period_start=date_trunc('month',now())-interval '1 month' WHERE id=${held.id}`;
        yield* service.commit(held.id);
        expect(
          (yield* sql<{
            status: string;
          }>`SELECT status FROM quota_reservations WHERE id=${held.id}`)[0]
            ?.status
        ).toBe("committed");
        expect(
          (yield* sql<{
            dmsSent: string;
          }>`SELECT dms_sent::text FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.dmsSent
        ).toBe("0");
        const pending = yield* service.reserve({
          id: crypto.randomUUID(),
          workspaceId: f.workspaceId,
          resource: "monthlyPosts",
          amount: 1,
          idempotencyKey: crypto.randomUUID(),
        });
        yield* sql`UPDATE quota_reservations SET expires_at=now()-interval '1 day' WHERE id=${pending.id}`;
        expect((yield* service.commit(pending.id).pipe(Effect.flip))._tag).toBe(
          "BillingStateError"
        );
      })
    );
  });

  it("keeps one staff user's two agencies and personal usage isolated and hides managed capacity details", async () => {
    await run(
      Effect.gen(function* () {
        const f = yield* ownerFixture;
        const agency = yield* AgencyService;
        const sql = yield* SqlClient.SqlClient;
        const service = yield* QuotaGuard;
        yield* provisionPaidSubscription(f.owner.user.id);
        const contexts = [];
        for (const name of ["North account", "South account"]) {
          const created = yield* agency.create(f.auth, { name });
          const accounts = yield* sql<{
            id: string;
          }>`SELECT id FROM billing_accounts WHERE agency_id=${created.id}`;
          const accountId = accounts[0]!.id;
          const workspaceId = makeId(WorkspaceId);
          yield* sql`INSERT INTO workspaces(id,name,billing_account_id,billing_owner_user_id,agency_id,is_personal) VALUES(${workspaceId},${name},${accountId},NULL,${created.id},false)`;
          yield* sql`INSERT INTO subscriptions(id,billing_account_id,billing_owner_user_id,plan,status,provider_subscription_id,current_period_start,current_period_end) VALUES(${crypto.randomUUID()},${accountId},NULL,'VIBE','active',${crypto.randomUUID()},now()-interval '1 day',now()+interval '1 month')`;
          contexts.push({ accountId, workspaceId });
        }
        for (const context of contexts) {
          yield* service.charge({
            workspaceId: context.workspaceId,
            resource: "monthlyPosts",
            idempotencyKey: "same-request",
            amount: 2,
          });
        }
        const rows = yield* sql<{
          billingAccountId: string;
          monthlyPosts: string;
        }>`SELECT billing_account_id,monthly_posts::text FROM subscriptions WHERE billing_account_id IN (${contexts[0]!.accountId},${contexts[1]!.accountId}) ORDER BY billing_account_id`;
        expect(rows.map((row) => row.monthlyPosts)).toEqual(["2", "2"]);
        expect(
          (yield* sql<{
            monthlyPosts: string;
          }>`SELECT monthly_posts::text FROM subscriptions WHERE billing_owner_user_id=${f.owner.user.id}`)[0]
            ?.monthlyPosts
        ).toBe("0");
        yield* sql`UPDATE subscriptions SET status='expired' WHERE billing_account_id=${contexts[0]!.accountId}`;
        const denied = yield* service
          .charge({
            workspaceId: contexts[0]!.workspaceId,
            resource: "monthlyPosts",
            idempotencyKey: crypto.randomUUID(),
          })
          .pipe(Effect.flip);
        expect(denied._tag).toBe("ForbiddenError");
        expect(Object.keys(denied)).not.toContain("current");
        expect(Object.keys(denied)).not.toContain("upgradeUrl");
        expect(
          (yield* resolveBillingAccount({
            workspaceId: contexts[1]!.workspaceId,
          })).ownerUserId
        ).toBeNull();
      })
    );
  });
});
