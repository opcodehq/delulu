import { ForbiddenError } from "@delulu/contracts";
import {
  ApiKeyId,
  type AuthContext,
  MemberId,
  makeId,
  PostId,
} from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import {
  Effect,
  String as EffectString,
  Layer,
  Option,
  Redacted,
} from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { AgencyService } from "../../src/agency";
import { AgencyCustomerService } from "../../src/agency-customers";
import { ApiKeyVerifier } from "../../src/api-key";
import { generateApiKey } from "../../src/api-key-format";
import { AuthorizationService } from "../../src/authorization";
import { BillingService } from "../../src/billing";
import { DeploymentConfig } from "../../src/deployment";
import { EntitlementPolicy } from "../../src/entitlements";
import { IdentityService } from "../../src/identity";
import { MembershipService } from "../../src/membership";
import { MessagingService } from "../../src/messaging";
import { VerifiedRecipientService } from "../../src/verified-recipient";
import { WorkspaceAccessService } from "../../src/workspace-access";
import {
  requirePersonalBillingOwner,
  workspaceSubscriptionActive,
} from "../../src/workspace-billing";
import { invitationMessaging } from "./invitation-messaging";

const verified = new Map<string, string>();
const Recipient = Layer.succeed(
  VerifiedRecipientService,
  VerifiedRecipientService.of({
    requireEmail: (externalId, email) =>
      verified.get(externalId) === email
        ? Effect.void
        : Effect.fail(
            new ForbiddenError({ message: "Verified recipient required" })
          ),
  })
);
const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
});
const Entitlements = EntitlementPolicy.layer.pipe(
  Layer.provide(
    DeploymentConfig.layer({
      mode: "hosted",
      registrationEnabled: true,
      version: "test",
      communityApiRatePerMinute: 120,
    })
  )
);
const App = Layer.mergeAll(
  AgencyService.layer,
  AgencyCustomerService.layer.pipe(
    Layer.provide([Recipient, invitationMessaging])
  ),
  IdentityService.layer,
  invitationMessaging,
  MembershipService.layer,
  BillingService.layer,
  ApiKeyVerifier.layer,
  WorkspaceAccessService.layer.pipe(
    Layer.provide([
      MembershipService.layer,
      AuthorizationService.layer,
      Entitlements,
    ])
  )
).pipe(Layer.provideMerge(Pg));
const session = (userId: AuthContext["userId"]): AuthContext => ({
  userId,
  credential: "session",
  scopes: "full",
});
const fixture = Effect.gen(function* () {
  const identity = yield* IdentityService;
  const agencies = yield* AgencyService;
  const customers = yield* AgencyCustomerService;
  const owner = yield* identity.resolve({
    sub: `agency_customer_owner_${crypto.randomUUID()}`,
  });
  const client = yield* identity.resolve({
    sub: `agency_customer_client_${crypto.randomUUID()}`,
  });
  const auth = session(owner.user.id);
  const agency = yield* agencies.create(auth, { name: "Customer studio" });
  verified.set(client.user.externalId, "client@example.test");
  return { identity, agencies, customers, owner, client, auth, agency };
});
const createInput = (name: string, grantCreatorAccess = false) => ({
  name,
  idempotencyKey: crypto.randomUUID(),
  grantCreatorAccess,
});

describe("agency customer ownership and access", () => {
  it("queues branded invitations for new email recipients and suppresses delivery after revocation", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { customers, auth, agency } = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE brands SET published = true, display_name = 'North Studio', support_email = 'help@north.example' WHERE agency_id = ${agency.id}`;
        const created = yield* customers.invite(auth, agency.id, {
          email: "new-client@example.test",
          role: "viewer",
          scope: "all",
          workspaceIds: [],
        });
        const rows = yield* sql<{
          id: string;
          userId: string | null;
          payload: { senderName: string; replyTo: string; text: string };
        }>`SELECT id, user_id, payload FROM message_deliveries WHERE idempotency_key = ${`agency-invitation:${created.invitation.id}`}`;
        expect(rows).toHaveLength(1);
        expect(rows[0]!.userId).toBeNull();
        expect(rows[0]!.payload).toMatchObject({
          senderName: "North Studio",
          replyTo: "help@north.example",
        });
        expect(rows[0]!.payload.text).toContain(created.token);
        const active = yield* customers.invite(auth, agency.id, {
          email: "active-client@example.test",
          role: "viewer",
          scope: "all",
          workspaceIds: [],
        });
        const activeRows = yield* sql<{
          id: string;
        }>`SELECT id FROM message_deliveries WHERE idempotency_key = ${`agency-invitation:${active.invitation.id}`}`;
        yield* (yield* MessagingService).deliver(activeRows[0]!.id);
        const sent = yield* sql<{
          status: string;
        }>`SELECT status FROM message_deliveries WHERE id = ${activeRows[0]!.id}`;
        expect(sent[0]!.status).toBe("sent");
        yield* customers.revokeInvitation(
          auth,
          agency.id,
          created.invitation.id
        );
        yield* (yield* MessagingService).deliver(rows[0]!.id);
        const result = yield* sql<{
          status: string;
        }>`SELECT status FROM message_deliveries WHERE id = ${rows[0]!.id}`;
        expect(result[0]!.status).toBe("suppressed");
      }).pipe(Effect.provide(App))
    );
  });

  it("deduplicates creation and keeps agency customers separate from personal payers", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { customers, owner, auth, agency } = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const input = createInput("First customer");
        const created = yield* Effect.all(
          Array.from({ length: 5 }, () =>
            customers.create(auth, agency.id, input)
          ),
          { concurrency: "unbounded" }
        );
        const changed = yield* customers
          .create(auth, agency.id, { ...input, name: "Changed" })
          .pipe(Effect.flip);
        const memberships = yield* MembershipService;
        const denied = yield* memberships.resolve({
          workspaceId: created[0]!.id,
          userId: owner.user.id,
        });
        const rows = yield* sql<{
          billingOwnerUserId: string | null;
          agencyId: string;
          kind: string;
        }>`SELECT w.billing_owner_user_id, w.agency_id, a.kind FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id WHERE w.id = ${created[0]!.id}`;
        return { created, changed, denied, rows, agency };
      }).pipe(Effect.provide(App))
    );
    expect(new Set(result.created.map((row) => row.id)).size).toBe(1);
    expect(result.changed._tag).toBe("ConflictError");
    expect(Option.isNone(result.denied)).toBe(true);
    expect(result.rows).toEqual([
      { billingOwnerUserId: null, agencyId: result.agency.id, kind: "agency" },
    ]);
  });

  it("requires live agency administration and explicit customer access", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { customers, owner, client, auth, agency } = yield* fixture;
        const memberships = yield* MembershipService;
        const delegated = yield* customers
          .create(
            { ...auth, credential: "oauth" },
            agency.id,
            createInput("Delegated")
          )
          .pipe(Effect.flip);
        const outsider = yield* customers
          .list(session(client.user.id), agency.id)
          .pipe(Effect.flip);
        const customer = yield* customers.create(
          auth,
          agency.id,
          createInput("Explicit access", true)
        );
        const own = yield* memberships.resolve({
          workspaceId: customer.id,
          userId: owner.user.id,
        });
        const other = yield* memberships.resolve({
          workspaceId: customer.id,
          userId: client.user.id,
        });
        return { delegated, outsider, own, other };
      }).pipe(Effect.provide(App))
    );
    expect(result.delegated._tag).toBe("ForbiddenError");
    expect(result.outsider._tag).toBe("ForbiddenError");
    expect(Option.getOrNull(result.own)?.role).toBe("admin");
    expect(Option.isNone(result.other)).toBe(true);
  });

  it("limits selected grants and extends all-customer grants only within their agency", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { customers, agencies, client, auth, agency } = yield* fixture;
        const memberships = yield* MembershipService;
        const first = yield* customers.create(
          auth,
          agency.id,
          createInput("Selected")
        );
        const second = yield* customers.create(
          auth,
          agency.id,
          createInput("Other")
        );
        const otherAgency = yield* agencies.create(auth, {
          name: "Separate studio",
        });
        const unrelated = yield* customers.create(
          auth,
          otherAgency.id,
          createInput("Unrelated")
        );
        const invitation = yield* customers.invite(auth, agency.id, {
          email: "client@example.test",
          role: "approver",
          scope: "selected",
          workspaceIds: [first.id],
        });
        yield* customers.accept(session(client.user.id), invitation.token);
        const selected = yield* memberships.listForUser(client.user.id);
        const foreign = yield* customers
          .invite(auth, agency.id, {
            email: "client@example.test",
            role: "viewer",
            scope: "selected",
            workspaceIds: [unrelated.id],
          })
          .pipe(Effect.flip);
        const allInvite = yield* customers.invite(auth, agency.id, {
          email: "client@example.test",
          role: "viewer",
          scope: "all",
          workspaceIds: [],
        });
        yield* customers.accept(session(client.user.id), allInvite.token);
        const future = yield* customers.create(
          auth,
          agency.id,
          createInput("Future")
        );
        const all = yield* memberships.listForUser(client.user.id);
        return { selected, all, first, second, unrelated, future, foreign };
      }).pipe(Effect.provide(App))
    );
    expect(
      result.selected.find((row) => row.workspaceId === result.first.id)?.role
    ).toBe("approver");
    expect(
      result.selected.some((row) => row.workspaceId === result.second.id)
    ).toBe(false);
    expect(result.all.map((row) => row.workspaceId)).toEqual(
      expect.arrayContaining([
        result.first.id,
        result.second.id,
        result.future.id,
      ])
    );
    expect(
      result.all.some((row) => row.workspaceId === result.unrelated.id)
    ).toBe(false);
    expect(result.foreign._tag).toBe("ForbiddenError");
  });

  it("revokes and narrows grants without deleting authored content or independent memberships", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { customers, identity, client, auth, agency } = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const memberships = yield* MembershipService;
        const keys = yield* ApiKeyVerifier;
        const first = yield* customers.create(
          auth,
          agency.id,
          createInput("First")
        );
        const second = yield* customers.create(
          auth,
          agency.id,
          createInput("Independent")
        );
        const invite = yield* customers.invite(auth, agency.id, {
          email: "client@example.test",
          role: "editor",
          scope: "all",
          workspaceIds: [],
        });
        const accepted = yield* customers.accept(
          session(client.user.id),
          invite.token
        );
        const member = yield* memberships.resolve({
          workspaceId: first.id,
          userId: client.user.id,
        });
        if (Option.isNone(member)) {
          return yield* Effect.die("Missing accepted membership");
        }
        const postId = makeId(PostId);
        const generated = yield* Effect.promise(() => generateApiKey());
        const keyId = makeId(ApiKeyId);
        yield* sql`INSERT INTO api_keys (id, workspace_id, created_by_member_id, name, key_prefix, key_hash, role, scopes)
          VALUES (${keyId}, ${first.id}, ${member.value.memberId}, 'Client key', ${generated.prefix}, ${generated.hash}, 'viewer', ${["posts:read"]})`;
        const activeKey = yield* keys.verify(generated.token);
        yield* sql`INSERT INTO posts (id, workspace_id, status, content, created_by_member_id, source) VALUES (${postId}, ${first.id}, 'draft', '{"groups":[{"id":"default","isDefault":true,"segments":[]}]}'::jsonb, ${member.value.memberId}, 'app')`;
        yield* sql`UPDATE workspace_members SET agency_managed = false, role = 'viewer' WHERE workspace_id = ${second.id} AND user_id = ${client.user.id}`;
        yield* customers.updateAccess(auth, agency.id, accepted.accessId, {
          role: "approver",
          scope: "selected",
          workspaceIds: [first.id],
        });
        const narrowed = yield* memberships.resolve({
          workspaceId: first.id,
          userId: client.user.id,
        });
        yield* customers.revokeAccess(auth, agency.id, accepted.accessId);
        yield* identity.resolveById(client.user.id);
        const revoked = yield* memberships.resolve({
          workspaceId: first.id,
          userId: client.user.id,
        });
        const independent = yield* memberships.resolve({
          workspaceId: second.id,
          userId: client.user.id,
        });
        const content = yield* sql<{
          id: string;
        }>`SELECT id FROM posts WHERE id = ${postId}`;
        const revokedKey = yield* keys.verify(generated.token);
        const keyState = yield* sql<{
          revokedAt: Date | null;
        }>`SELECT revoked_at FROM api_keys WHERE id = ${keyId}`;
        return {
          narrowed,
          revoked,
          independent,
          content,
          activeKey,
          revokedKey,
          keyState,
        };
      }).pipe(Effect.provide(App))
    );
    expect(Option.getOrNull(result.narrowed)?.role).toBe("approver");
    expect(Option.isNone(result.revoked)).toBe(true);
    expect(Option.getOrNull(result.independent)?.role).toBe("viewer");
    expect(result.content).toHaveLength(1);
    expect(Option.isSome(result.activeKey)).toBe(true);
    expect(Option.isNone(result.revokedKey)).toBe(true);
    expect(result.keyState[0]!.revokedAt).not.toBeNull();
  });

  it("checks verified recipient and serializes double acceptance and revocation", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { customers, owner, client, auth, agency } = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const customer = yield* customers.create(
          auth,
          agency.id,
          createInput("Invitation customer")
        );
        const input = {
          email: "client@example.test",
          role: "editor" as const,
          scope: "selected" as const,
          workspaceIds: [customer.id],
        };
        const invite = yield* customers.invite(auth, agency.id, input);
        const wrong = yield* customers
          .accept(session(owner.user.id), invite.token)
          .pipe(Effect.flip);
        const race = yield* Effect.all(
          [
            customers
              .accept(session(client.user.id), invite.token)
              .pipe(Effect.result),
            customers
              .accept(session(client.user.id), invite.token)
              .pipe(Effect.result),
          ],
          { concurrency: "unbounded" }
        );
        const revokeAccepted = yield* customers
          .revokeInvitation(auth, agency.id, invite.invitation.id)
          .pipe(Effect.flip);
        const expired = yield* customers.invite(auth, agency.id, input);
        yield* sql`UPDATE agency_customer_invitations SET expires_at = now() - interval '1 second' WHERE id = ${expired.invitation.id}`;
        const expires = yield* customers
          .accept(session(client.user.id), expired.token)
          .pipe(Effect.flip);
        const revoked = yield* customers.invite(auth, agency.id, input);
        yield* customers.revokeInvitation(
          auth,
          agency.id,
          revoked.invitation.id
        );
        const revokedAccept = yield* customers
          .accept(session(client.user.id), revoked.token)
          .pipe(Effect.flip);
        const concurrent = yield* customers.invite(auth, agency.id, input);
        const concurrentResults = yield* Effect.all(
          [
            customers
              .accept(session(client.user.id), concurrent.token)
              .pipe(Effect.result),
            customers
              .revokeInvitation(auth, agency.id, concurrent.invitation.id)
              .pipe(Effect.result),
          ],
          { concurrency: "unbounded" }
        );
        const state = yield* sql<{
          acceptedAt: Date | null;
          revokedAt: Date | null;
        }>`SELECT accepted_at, revoked_at FROM agency_customer_invitations WHERE id = ${concurrent.invitation.id}`;
        return {
          wrong,
          race,
          revokeAccepted,
          expires,
          revokedAccept,
          concurrentResults,
          state,
        };
      }).pipe(Effect.provide(App))
    );
    expect(result.wrong._tag).toBe("ForbiddenError");
    expect(result.race.filter((row) => row._tag === "Success")).toHaveLength(1);
    expect(result.revokeAccepted._tag).toBe("ConflictError");
    expect(result.expires._tag).toBe("ConflictError");
    expect(result.revokedAccept._tag).toBe("ConflictError");
    expect(
      result.concurrentResults.filter((row) => row._tag === "Success")
    ).toHaveLength(1);
    expect(Boolean(result.state[0]!.acceptedAt)).not.toBe(
      Boolean(result.state[0]!.revokedAt)
    );
  });

  it("does not inherit a staff subscription and returns only workspace usage", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { customers, owner, auth, agency } = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const access = yield* WorkspaceAccessService;
        const billing = yield* BillingService;
        yield* sql`INSERT INTO subscriptions (id, billing_owner_user_id, plan, status, monthly_posts) VALUES (${crypto.randomUUID()}, ${owner.user.id}, 'PRO', 'active', 999)`;
        const customer = yield* customers.create(
          auth,
          agency.id,
          createInput("Funded staff", true)
        );
        const read = yield* access.require({
          workspaceId: customer.id,
          auth,
          scope: "posts:read",
        });
        const write = yield* access
          .require({ workspaceId: customer.id, auth, scope: "posts:write" })
          .pipe(Effect.flip);
        const connecting = yield* access
          .require({ workspaceId: customer.id, auth, scope: "accounts:write" })
          .pipe(Effect.flip);
        const financial = yield* requirePersonalBillingOwner(read).pipe(
          Effect.flip
        );
        const active = yield* workspaceSubscriptionActive(customer.id);
        const personalActive = yield* workspaceSubscriptionActive(
          owner.personalWorkspace!.id
        );
        const usage = yield* billing.workspaceUsage(customer.id);
        return {
          read,
          write,
          connecting,
          financial,
          active,
          personalActive,
          usage,
        };
      }).pipe(Effect.provide(App))
    );
    expect(result.read.billingOwnerUserId).toBeNull();
    expect(result.write._tag).toBe("ForbiddenError");
    expect(result.connecting._tag).toBe("ForbiddenError");
    expect(result.financial._tag).toBe("ForbiddenError");
    expect(result.active).toBe(false);
    expect(result.personalActive).toBe(true);
    expect(result.usage.usage.monthlyPosts).toBe(0);
  });
});
