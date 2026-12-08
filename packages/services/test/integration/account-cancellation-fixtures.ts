import {
  type AuthContext,
  MemberId,
  makeId,
  SubscriptionId,
  WorkspaceId,
} from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { AgencyService } from "../../src/agency";
import {
  BillingProviderConfig,
  BillingProviderService,
} from "../../src/billing-provider";
import { BillingOwnerTransfers } from "../../src/billing-transfer";
import { CancellationService } from "../../src/cancellation";
import { IdentityService } from "../../src/identity";
import { type EnqueueJob, JobService } from "../../src/jobs";
import { LifecycleService } from "../../src/lifecycle";
import {
  LifecycleProvider,
  MessagingService,
  TransactionalEmailProvider,
} from "../../src/messaging";
import { R2Service } from "../../src/r2";
import { provisionPaidSubscription } from "./paid-subscription";

export const session = (userId: AuthContext["userId"]): AuthContext => ({
  userId,
  credential: "session",
  scopes: "full",
});

export const cancellationApp = (
  options: {
    readonly billing?: Partial<BillingProviderService["Service"]>;
    readonly retireUpload?: R2Service["Service"]["retireUpload"];
    readonly remove?: R2Service["Service"]["remove"];
    readonly send?: TransactionalEmailProvider["Service"]["send"];
    readonly track?: LifecycleProvider["Service"]["track"];
    readonly supportsIdempotency?: boolean;
  } = {}
) => {
  const intents: EnqueueJob[] = [];
  const removed: string[] = [];
  const retired: string[] = [];
  const Pg = PgClient.layer({
    types: makePostgresTypes(),
    url: Redacted.make(
      process.env.DATABASE_URL ??
        "postgres://delulu:delulu@localhost:5432/delulu"
    ),
    transformQueryNames: EffectString.camelToSnake,
    transformResultNames: EffectString.snakeToCamel,
    transformJson: true,
  });
  const Jobs = Layer.succeed(
    JobService,
    JobService.of({
      enqueue: (input) =>
        Effect.sync(() => {
          intents.push(input);
          return crypto.randomUUID();
        }),
      cancel: () => Effect.void,
    })
  );
  const provider = {
    createAccountCustomer: () =>
      Effect.succeed({ customerId: "test-customer" }),
    scheduleCancellation: () => Effect.succeed({}),
    undoCancellation: () => Effect.succeed({}),
    creditWallet: () => Effect.void,
    portal: () => Effect.succeed("https://billing.example.test/portal"),
    checkout: () => Effect.succeed("https://billing.example.test/recovery"),
    checkoutAccount: () =>
      Effect.succeed({
        url: "https://billing.example.test/recovery",
        sessionId: "test-session",
      }),
    ...options.billing,
  };
  const Billing = Layer.succeed(
    BillingProviderService,
    BillingProviderService.of(provider)
  );
  const Config = Layer.succeed(
    BillingProviderConfig,
    BillingProviderConfig.of({
      apiKey: "test-unused",
      environment: "test_mode",
      appBaseUrl: "https://app.example.test",
    })
  );
  const r2 = {
    configured: true,
    presignPut: () => Effect.succeed("https://objects.example.test/put"),
    presignVerifiedPut: () =>
      Effect.succeed({
        url: "https://objects.example.test/put",
        headers: {},
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    presignGet: () => Effect.succeed("https://objects.example.test/get"),
    publicUrl: (key: string) => `https://objects.example.test/${key}`,
    head: () => Effect.succeed({ size: 1, contentType: "text/plain" }),
    hashSha256: () => Effect.succeed("a".repeat(64)),
    sealUpload: () => Effect.succeed({ size: 1, contentType: "text/plain" }),
    remove:
      options.remove ??
      ((key: string) =>
        Effect.sync(() => {
          removed.push(key);
        })),
    retireUpload:
      options.retireUpload ??
      ((key: string) =>
        Effect.sync(() => {
          retired.push(key);
        })),
  };
  const R2 = Layer.succeed(R2Service, R2Service.of(r2));
  const Providers = Layer.mergeAll(
    Layer.succeed(
      LifecycleProvider,
      LifecycleProvider.of({
        name: "noop",
        supportsIdempotency: options.supportsIdempotency ?? true,
        identify: () => Effect.void,
        track: options.track ?? (() => Effect.void),
      })
    ),
    Layer.succeed(
      TransactionalEmailProvider,
      TransactionalEmailProvider.of({
        name: "noop",
        supportsIdempotency: options.supportsIdempotency ?? true,
        send:
          options.send ?? (() => Effect.succeed({ messageId: "test-message" })),
      })
    )
  );
  const Messaging = MessagingService.layer.pipe(
    Layer.provide([Providers, Jobs])
  );
  const Cancellation = CancellationService.layer.pipe(
    Layer.provide([Billing, Config, Jobs, Messaging, R2])
  );
  const Lifecycle = LifecycleService.layer.pipe(
    Layer.provide([Jobs, Messaging])
  );
  const App = Layer.mergeAll(
    Cancellation,
    Lifecycle,
    Messaging,
    IdentityService.layer,
    AgencyService.layer,
    BillingOwnerTransfers.layer,
    Jobs
  ).pipe(Layer.provideMerge(Pg));
  return { App, intents, removed, retired };
};

export const accountFixture = Effect.fn("test.accountCancellationFixture")(
  function* () {
    const identity = yield* IdentityService;
    const agencies = yield* AgencyService;
    const sql = yield* SqlClient.SqlClient;
    const unique = crypto.randomUUID();
    const owner = yield* identity.resolve({
      sub: `cancel-owner-${unique}`,
      email: `owner-${unique}@example.test`,
    });
    const clientA = yield* identity.resolve({
      sub: `cancel-client-a-${unique}`,
      email: `client-a-${unique}@example.test`,
    });
    const clientB = yield* identity.resolve({
      sub: `cancel-client-b-${unique}`,
      email: `client-b-${unique}@example.test`,
    });
    const agencyA = yield* agencies.create(session(owner.user.id), {
      name: "North Studio",
    });
    const agencyB = yield* agencies.create(session(owner.user.id), {
      name: "South Studio",
    });
    const accounts = yield* sql<{
      id: string;
      agencyId: string | null;
      ownerUserId: string | null;
    }>`SELECT id, agency_id, owner_user_id FROM billing_accounts WHERE agency_id IN (${agencyA.id}, ${agencyB.id}) OR owner_user_id = ${owner.user.id}`;
    const accountA = accounts.find((row) => row.agencyId === agencyA.id)!.id;
    const accountB = accounts.find((row) => row.agencyId === agencyB.id)!.id;
    const personalAccount = accounts.find(
      (row) => row.ownerUserId === owner.user.id
    )!.id;
    const workspaceA = makeId(WorkspaceId);
    const workspaceB = makeId(WorkspaceId);
    const workspaceA2 = makeId(WorkspaceId);
    for (const input of [
      {
        id: workspaceA,
        accountId: accountA,
        agencyId: agencyA.id,
        name: "North Customer One",
        clientId: clientA.user.id,
      },
      {
        id: workspaceA2,
        accountId: accountA,
        agencyId: agencyA.id,
        name: "North Customer Two",
        clientId: clientB.user.id,
      },
      {
        id: workspaceB,
        accountId: accountB,
        agencyId: agencyB.id,
        name: "South Customer",
        clientId: clientB.user.id,
      },
    ]) {
      yield* sql`INSERT INTO workspaces (id, name, agency_id, billing_account_id, billing_owner_user_id, is_personal) VALUES (${input.id}, ${input.name}, ${input.agencyId}, ${input.accountId}, NULL, false)`;
      yield* sql`INSERT INTO workspace_members (id, workspace_id, user_id, role) VALUES (${makeId(MemberId)}, ${input.id}, ${input.clientId}, 'viewer')`;
    }
    yield* provisionPaidSubscription(owner.user.id, "VIBE");
    for (const account of [accountA, accountB]) {
      yield* sql`INSERT INTO subscriptions (id, billing_account_id, billing_owner_user_id, provider_customer_id, provider_subscription_id, plan, status, current_period_start, paid_since, current_period_end, billing_interval, currency, recurring_amount_minor) VALUES (${makeId(SubscriptionId)}, ${account}, NULL, ${`customer-${account}`}, ${`sub-${account}`}, 'VIBE', 'active', now() - interval '31 days', now() - interval '31 days', now() + interval '30 days', 'MONTHLY', 'USD', 1000)`;
    }
    return {
      owner,
      clientA,
      clientB,
      agencyA,
      agencyB,
      accountA,
      accountB,
      personalAccount,
      workspaceA,
      workspaceA2,
      workspaceB,
    };
  }
);
