import { ConflictError } from "@delulu/contracts";
import {
  type AuthContext,
  makeSubscriptionRepository,
  makeTransactionRepository,
  Subscription,
  Transaction,
} from "@delulu/core";
import type { AccountBillingWebhookEvent } from "@delulu/core/domain/account-billing-event";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import {
  Effect,
  String as EffectString,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountBillingWebhookService } from "../../src/account-billing-webhooks";
import { AgencyService } from "../../src/agency";
import { AgencyCustomerService } from "../../src/agency-customers";
import { AgencyFundingService } from "../../src/agency-funding";
import { BillingOperationFailure } from "../../src/billing-operation";
import {
  BillingProviderConfig,
  BillingProviderService,
  billingProductId,
} from "../../src/billing-provider";
import { applyBillingWebhook } from "../../src/billing-webhooks";
import { DeploymentConfig } from "../../src/deployment";
import { EntitlementPolicy } from "../../src/entitlements";
import { IdentityService } from "../../src/identity";
import { type JobIntent, JobTransport } from "../../src/job-transport";
import { JobService } from "../../src/jobs";
import { VerifiedRecipientService } from "../../src/verified-recipient";
import { accountSubscriptionActive } from "../../src/workspace-billing";
import { invitationMessaging } from "./invitation-messaging";

const createCustomer = vi.fn((input: { accountId: string }) =>
  Effect.succeed({ customerId: `provider_customer_${input.accountId}` })
);
const checkoutAccount = vi.fn((input: { checkoutIntentId: string }) =>
  Effect.succeed({
    url: `https://checkout.example.test/session/${input.checkoutIntentId}`,
    sessionId: `session_${input.checkoutIntentId}`,
  })
);
const portal = vi.fn((customerId: string) =>
  Effect.succeed(`https://billing.example.test/${customerId}`)
);
const Provider = Layer.succeed(
  BillingProviderService,
  BillingProviderService.of({
    createAccountCustomer: createCustomer,
    checkoutAccount,
    portal,
    checkout: () => Effect.succeed("https://personal.example.test/checkout"),
    scheduleCancellation: () => Effect.succeed({}),
    undoCancellation: () => Effect.succeed({}),
    creditWallet: () => Effect.void,
  })
);
const ProviderConfig = Layer.succeed(BillingProviderConfig, {
  apiKey: "local-only",
  environment: "test_mode",
  appBaseUrl: "https://app.example.test",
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
const Recipient = Layer.succeed(
  VerifiedRecipientService,
  VerifiedRecipientService.of({ requireEmail: () => Effect.void })
);
const jobIntents: JobIntent[] = [];
const Jobs = JobService.layer.pipe(
  Layer.provide(
    Layer.succeed(JobTransport, {
      prepare: async (intent) => {
        jobIntents.push(intent);
      },
    })
  )
);
const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
});
const App = Layer.mergeAll(
  IdentityService.layer,
  AgencyService.layer,
  AgencyCustomerService.layer.pipe(
    Layer.provide([Recipient, invitationMessaging])
  ),
  AgencyFundingService.layer.pipe(Layer.provide([Provider, Entitlements])),
  AccountBillingWebhookService.layer.pipe(Layer.provide([ProviderConfig, Jobs]))
).pipe(Layer.provideMerge(Pg));
const session = (userId: AuthContext["userId"]): AuthContext => ({
  userId,
  credential: "session",
  scopes: "full",
});
const fixture = Effect.gen(function* () {
  const identity = yield* IdentityService;
  const agencies = yield* AgencyService;
  const funding = yield* AgencyFundingService;
  const webhooks = yield* AccountBillingWebhookService;
  const sql = yield* SqlClient.SqlClient;
  const owner = yield* identity.resolve({
    sub: `funding_financial_${crypto.randomUUID()}`,
    email: "shared-contact@example.test",
    name: "Financial owner",
  });
  const auth = session(owner.user.id);
  const first = yield* agencies.create(auth, { name: "First billing studio" });
  const second = yield* agencies.create(auth, {
    name: "Second billing studio",
  });
  const firstView = yield* funding.get(auth, first.id);
  const secondView = yield* funding.get(auth, second.id);
  return {
    identity,
    funding,
    webhooks,
    sql,
    owner,
    auth,
    first,
    second,
    firstView,
    secondView,
  };
});
const input = () => ({
  plan: "VIBE" as const,
  interval: "MONTHLY" as const,
  currency: "USD" as const,
  idempotencyKey: crypto.randomUUID(),
});
const activeEvent = (
  accountId: string,
  intentId: string,
  overrides: Partial<
    Extract<AccountBillingWebhookEvent, { _tag: "SubscriptionChanged" }>
  > = {}
): Extract<AccountBillingWebhookEvent, { _tag: "SubscriptionChanged" }> => ({
  _tag: "SubscriptionChanged",
  eventId: crypto.randomUUID(),
  providerEventType: "subscription.active",
  providerOccurredAt: "2026-12-08T00:00:00.000Z",
  billingAccountId: accountId,
  checkoutIntentId: intentId,
  claimedOwnerUserId: null,
  providerProductId: billingProductId("test_mode", "VIBE", "MONTHLY", "USD"),
  providerCustomerId: `provider_customer_${accountId}`,
  providerSubscriptionId: `provider_subscription_${crypto.randomUUID()}`,
  plan: "VIBE",
  status: "active",
  currentPeriodStart: "2026-12-08T00:00:00.000Z",
  currentPeriodEnd: "2027-01-08T00:00:00.000Z",
  billingInterval: "MONTHLY",
  currency: "USD",
  recurringAmountMinor: 999,
  cancelAtPeriodEnd: false,
  ...overrides,
});
beforeEach(() => {
  vi.clearAllMocks();
  jobIntents.length = 0;
  createCustomer.mockImplementation((command) =>
    Effect.succeed({ customerId: `provider_customer_${command.accountId}` })
  );
  checkoutAccount.mockImplementation((command) =>
    Effect.succeed({
      url: `https://checkout.example.test/session/${command.checkoutIntentId}`,
      sessionId: `session_${command.checkoutIntentId}`,
    })
  );
});

describe("agency purchase and verified account funding", () => {
  it("deduplicates concurrent checkout commands and resumes the recorded purchase after reload", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, sql, auth, first, firstView } = yield* fixture;
        const command = input();
        const responses = yield* Effect.all(
          Array.from({ length: 4 }, () =>
            funding.checkout(auth, first.id, command).pipe(Effect.result)
          ),
          { concurrency: "unbounded" }
        );
        const changed = yield* funding
          .checkout(auth, first.id, { ...command, currency: "INR" })
          .pipe(Effect.flip);
        const resumed = yield* funding.resumeCheckout(auth, first.id);
        const intents = yield* sql<{
          id: string;
        }>`SELECT id FROM billing_checkout_intents WHERE billing_account_id = ${firstView.accountId}`;
        return { responses, changed, resumed, intents };
      }).pipe(Effect.provide(App))
    );
    const successes = result.responses
      .filter((response) => response._tag === "Success")
      .map((response) => response.success);
    expect(successes.length).toBeGreaterThan(0);
    expect(new Set(successes.map((response) => response.intentId)).size).toBe(
      1
    );
    expect(result.intents).toHaveLength(1);
    expect(result.resumed).toEqual(successes[0]);
    expect(createCustomer).toHaveBeenCalledTimes(1);
    expect(checkoutAccount).toHaveBeenCalledTimes(1);
    expect(result.changed._tag).toBe("ConflictError");
    const identities = checkoutAccount.mock.calls.map(
      ([command]) => (command as { checkoutIntentId: string }).checkoutIntentId
    );
    expect(new Set(identities).size).toBe(1);
  });

  it("keeps unknown checkout outcomes claimed across retry, expiry and reload", async () => {
    checkoutAccount.mockImplementationOnce(
      () =>
        Effect.fail(
          new BillingOperationFailure({
            message: "Provider timed out",
            outcome: "unknown",
          })
        ) as never
    );
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, sql, auth, first, firstView } = yield* fixture;
        const command = input();
        const failure = yield* funding
          .checkout(auth, first.id, command)
          .pipe(Effect.flip);
        const retry = yield* funding
          .resumeCheckout(auth, first.id)
          .pipe(Effect.flip);
        yield* sql`UPDATE billing_checkout_intents SET expires_at = now() - interval '1 day' WHERE billing_account_id = ${firstView.accountId}`;
        const fresh = yield* funding
          .checkout(auth, first.id, input())
          .pipe(Effect.flip);
        const status = yield* funding.get(auth, first.id);
        const claims =
          yield* sql`SELECT id FROM billing_checkout_intents WHERE billing_account_id = ${firstView.accountId} AND provider_operation_token IS NOT NULL`;
        return { failure, retry, fresh, status, claims };
      }).pipe(Effect.provide(App))
    );
    expect(result.failure._tag).toBe("ConflictError");
    expect(result.retry._tag).toBe("ConflictError");
    expect(result.fresh._tag).toBe("ConflictError");
    expect(result.status.operationPending).toBe(true);
    expect(result.status.reconciliationPending).toBe(true);
    expect(result.claims).toHaveLength(1);
    expect(checkoutAccount).toHaveBeenCalledTimes(1);
  });

  it("resolves only the matching unknown checkout after a verified subscription event", async () => {
    checkoutAccount.mockImplementationOnce(
      () =>
        Effect.fail(
          new BillingOperationFailure({
            message: "Response lost",
            outcome: "unknown",
          })
        ) as never
    );
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, webhooks, sql, auth, first, firstView } =
          yield* fixture;
        yield* funding.checkout(auth, first.id, input()).pipe(Effect.flip);
        const intents = yield* sql<{
          id: string;
        }>`SELECT id FROM billing_checkout_intents WHERE billing_account_id = ${firstView.accountId}`;
        yield* sql`INSERT INTO billing_payment_reconciliation (provider_event_id, billing_account_id, reason, payload) VALUES (${crypto.randomUUID()}, ${firstView.accountId}, 'other_payment_review', '{}'::jsonb)`;
        const event = activeEvent(firstView.accountId, intents[0]!.id);
        const confirmed = yield* webhooks.apply(event);
        const cases = yield* sql<{
          reason: string;
          status: string;
        }>`SELECT reason, status FROM billing_payment_reconciliation WHERE billing_account_id = ${firstView.accountId}`;
        const status = yield* funding.get(auth, first.id);
        return { confirmed, cases, status };
      }).pipe(Effect.provide(App))
    );
    expect(result.confirmed.applied).toBe(true);
    expect(result.status.status).toBe("active");
    expect(result.status.operationPending).toBe(false);
    expect(result.status.reconciliationPending).toBe(true);
    expect(result.cases).toEqual(
      expect.arrayContaining([
        { reason: "provider_checkout_outcome_unknown", status: "resolved" },
        { reason: "other_payment_review", status: "open" },
      ])
    );
  });

  it("holds a lost customer-creation result without another provider attempt", async () => {
    createCustomer.mockImplementationOnce(
      () =>
        Effect.fail(
          new BillingOperationFailure({
            message: "Connection lost",
            outcome: "unknown",
          })
        ) as never
    );
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, auth, first } = yield* fixture;
        yield* funding.checkout(auth, first.id, input()).pipe(Effect.flip);
        yield* funding.resumeCheckout(auth, first.id).pipe(Effect.flip);
        return yield* funding.get(auth, first.id);
      }).pipe(Effect.provide(App))
    );
    expect(result.operationPending).toBe(true);
    expect(result.reconciliationPending).toBe(true);
    expect(createCustomer).toHaveBeenCalledTimes(1);
    expect(checkoutAccount).not.toHaveBeenCalled();
  });

  it("allows retry after a definite rejection without creating another customer", async () => {
    checkoutAccount.mockImplementationOnce(
      () =>
        Effect.fail(
          new BillingOperationFailure({
            message: "Invalid provider request",
            outcome: "rejected",
          })
        ) as never
    );
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, auth, first } = yield* fixture;
        yield* funding.checkout(auth, first.id, input()).pipe(Effect.flip);
        const status = yield* funding.get(auth, first.id);
        const resumed = yield* funding.resumeCheckout(auth, first.id);
        return { status, resumed };
      }).pipe(Effect.provide(App))
    );
    expect(result.status.operationPending).toBe(false);
    expect(result.status.reconciliationPending).toBe(false);
    expect(result.resumed.url).toContain("checkout.example.test");
    expect(createCustomer).toHaveBeenCalledTimes(1);
    expect(checkoutAccount).toHaveBeenCalledTimes(2);
  });

  it("activates only the matched account and decodes agency financial rows through real model codecs", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, webhooks, auth, first, firstView, secondView } =
          yield* fixture;
        const customers = yield* AgencyCustomerService;
        const customer = yield* customers.create(auth, first.id, {
          name: "Funded job customer",
          idempotencyKey: crypto.randomUUID(),
          grantCreatorAccess: false,
        });
        const checkout = yield* funding.checkout(auth, first.id, input());
        const event = activeEvent(firstView.accountId, checkout.intentId);
        const applied = yield* webhooks.apply(event);
        const duplicate = yield* webhooks.apply(event);
        const firstStatus = yield* funding.get(auth, first.id);
        const secondActive = yield* accountSubscriptionActive(
          secondView.accountId
        );
        const sql = yield* SqlClient.SqlClient;
        const subscriptionQuery = SqlSchema.findOneOption({
          Request: Schema.String,
          Result: Subscription,
          execute: (id) =>
            sql`SELECT * FROM subscriptions WHERE billing_account_id = ${id}`,
        });
        const subscription = yield* subscriptionQuery(firstView.accountId).pipe(
          Effect.orDie
        );
        const transaction: AccountBillingWebhookEvent = {
          _tag: "TransactionChanged",
          eventId: crypto.randomUUID(),
          providerEventType: "payment.succeeded",
          providerOccurredAt: "2026-12-08T00:01:00.000Z",
          billingAccountId: firstView.accountId,
          checkoutIntentId: checkout.intentId,
          claimedOwnerUserId: null,
          providerProductId: null,
          providerTransactionId: crypto.randomUUID(),
          amountMinor: 999,
          currency: "USD",
          status: "succeeded",
          metadata: {
            providerCustomerId: event.providerCustomerId,
            providerSubscriptionId: event.providerSubscriptionId,
          },
        };
        yield* webhooks.apply(transaction);
        const transactionQuery = SqlSchema.findOneOption({
          Request: Schema.String,
          Result: Transaction,
          execute: (id) =>
            sql`SELECT * FROM transactions WHERE billing_account_id = ${id}`,
        });
        const payment = yield* transactionQuery(firstView.accountId).pipe(
          Effect.orDie
        );
        return {
          applied,
          duplicate,
          firstStatus,
          secondActive,
          subscription,
          payment,
          customer,
        };
      }).pipe(Effect.provide(App))
    );
    expect(result.applied.applied).toBe(true);
    expect(result.duplicate.applied).toBe(false);
    expect(result.firstStatus.status).toBe("active");
    expect(result.secondActive).toBe(false);
    expect(
      Option.getOrNull(result.subscription)?.billingOwnerUserId
    ).toBeNull();
    expect(Option.getOrNull(result.payment)?.billingOwnerUserId).toBeNull();
    expect(jobIntents).toHaveLength(1);
    expect(jobIntents[0]?.job).toMatchObject({
      workspaceId: result.customer.id,
      payload: {
        _tag: "ReconcileBillingAccount",
        billingAccountId: result.firstStatus.accountId,
      },
    });
  });

  it("audits wrong account, catalog and provider identities without granting another agency access", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, webhooks, sql, auth, first, firstView, secondView } =
          yield* fixture;
        const checkout = yield* funding.checkout(auth, first.id, input());
        const mismatch = yield* webhooks.apply(
          activeEvent(secondView.accountId, checkout.intentId, {
            providerCustomerId: `provider_customer_${secondView.accountId}`,
          })
        );
        const product = yield* webhooks.apply(
          activeEvent(firstView.accountId, checkout.intentId, {
            providerProductId: "unknown-product",
          })
        );
        const owner = yield* webhooks.apply(
          activeEvent(firstView.accountId, checkout.intentId, {
            claimedOwnerUserId: "personal-payer",
          })
        );
        const cases = yield* sql<{
          reason: string;
        }>`SELECT reason FROM billing_payment_reconciliation WHERE billing_account_id IN (${firstView.accountId}, ${secondView.accountId})`;
        const firstActive = yield* accountSubscriptionActive(
          firstView.accountId
        );
        const secondActive = yield* accountSubscriptionActive(
          secondView.accountId
        );
        return { mismatch, product, owner, cases, firstActive, secondActive };
      }).pipe(Effect.provide(App))
    );
    expect(
      [result.mismatch, result.product, result.owner].every(
        (value) => value.reconciled
      )
    ).toBe(true);
    expect(result.cases.map((row) => row.reason)).toEqual(
      expect.arrayContaining([
        "checkout_intent_account_mismatch",
        "checkout_catalog_product_mismatch",
        "conflicting_personal_payer_identity",
      ])
    );
    expect(result.firstActive).toBe(false);
    expect(result.secondActive).toBe(false);
  });

  it("does not assign unknown money by contact email and preserves newer provider state", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, webhooks, auth, first, firstView } = yield* fixture;
        const unassigned = yield* webhooks.resolveTarget({
          claimedAccountId: null,
          checkoutIntentId: null,
          claimedOwnerUserId: null,
          providerCustomerId: "unbound-customer",
          providerSubscriptionId: null,
        });
        const checkout = yield* funding.checkout(auth, first.id, input());
        const event = activeEvent(firstView.accountId, checkout.intentId);
        yield* webhooks.apply(event);
        const stale = yield* webhooks.apply({
          ...event,
          eventId: crypto.randomUUID(),
          providerEventType: "subscription.cancelled",
          providerOccurredAt: "2026-12-07T23:00:00.000Z",
          status: "cancelled",
        });
        const current = yield* funding.get(auth, first.id);
        return { unassigned, stale, current };
      }).pipe(Effect.provide(App))
    );
    expect(result.unassigned).toEqual({
      billingAccountId: null,
      checkoutIntentId: null,
      claimedOwnerUserId: null,
    });
    expect(result.stale.stale).toBe(true);
    expect(result.current.status).toBe("active");
  });

  it("rejects a provider customer reused across accounts before creating a checkout or exposing its portal", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, sql, auth, first, firstView, second, secondView } =
          yield* fixture;
        yield* funding.checkout(auth, first.id, input());
        const priorCalls = checkoutAccount.mock.calls.length;
        createCustomer.mockImplementation(() =>
          Effect.succeed({
            customerId: `provider_customer_${firstView.accountId}`,
          })
        );
        const collision = yield* funding
          .checkout(auth, second.id, input())
          .pipe(Effect.flip);
        const portalResult = yield* funding
          .portal(auth, second.id)
          .pipe(Effect.flip);
        const bindings =
          yield* sql`SELECT provider_customer_id FROM billing_provider_accounts WHERE billing_account_id = ${secondView.accountId}`;
        const cases =
          yield* sql`SELECT provider_event_id FROM billing_payment_reconciliation WHERE billing_account_id = ${secondView.accountId}`;
        return {
          collision,
          portalResult,
          bindings,
          cases,
          priorCalls,
          calls: checkoutAccount.mock.calls.length,
        };
      }).pipe(Effect.provide(App))
    );
    expect(result.collision._tag).toBe("ConflictError");
    expect(result.portalResult._tag).toBe("NotFoundError");
    expect(result.bindings).toHaveLength(0);
    expect(result.cases).toHaveLength(1);
    expect(result.calls).toBe(result.priorCalls);
    expect(portal).not.toHaveBeenCalled();
  });

  it("serializes a shared provider payment identity before assigning a ledger owner", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const {
          funding,
          webhooks,
          sql,
          auth,
          first,
          firstView,
          second,
          secondView,
        } = yield* fixture;
        const firstCheckout = yield* funding.checkout(auth, first.id, input());
        const secondCheckout = yield* funding.checkout(
          auth,
          second.id,
          input()
        );
        const paymentId = crypto.randomUUID();
        const payment = (
          accountId: string,
          intentId: string
        ): Extract<
          AccountBillingWebhookEvent,
          { _tag: "TransactionChanged" }
        > => ({
          _tag: "TransactionChanged",
          eventId: crypto.randomUUID(),
          providerEventType: "payment.succeeded",
          providerOccurredAt: new Date().toISOString(),
          billingAccountId: accountId,
          checkoutIntentId: intentId,
          claimedOwnerUserId: null,
          providerProductId: null,
          providerTransactionId: paymentId,
          amountMinor: 999,
          currency: "USD",
          status: "succeeded",
          metadata: { providerCustomerId: `provider_customer_${accountId}` },
        });
        const responses = yield* Effect.all(
          [
            webhooks.apply(
              payment(firstView.accountId, firstCheckout.intentId)
            ),
            webhooks.apply(
              payment(secondView.accountId, secondCheckout.intentId)
            ),
          ],
          { concurrency: "unbounded" }
        );
        const ledger = yield* sql<{
          billingAccountId: string;
        }>`SELECT billing_account_id FROM transactions WHERE provider_transaction_id = ${paymentId}`;
        const cases = yield* sql<{
          billingAccountId: string;
          reason: string;
        }>`SELECT billing_account_id, reason FROM billing_payment_reconciliation WHERE billing_account_id IN (${firstView.accountId}, ${secondView.accountId})`;
        return { responses, ledger, cases };
      }).pipe(Effect.provide(App))
    );
    expect(
      result.responses.filter((response) => response.applied)
    ).toHaveLength(1);
    expect(
      result.responses.filter((response) => response.reconciled)
    ).toHaveLength(1);
    expect(result.ledger).toHaveLength(1);
    expect(result.cases).toHaveLength(1);
    expect(result.cases[0]?.reason).toBe("transaction_account_mismatch");
    expect(result.cases[0]?.billingAccountId).not.toBe(
      result.ledger[0]?.billingAccountId
    );
  });

  it("protects payment ownership when legacy personal and agency events arrive together", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, webhooks, sql, auth, first, firstView, owner } =
          yield* fixture;
        const checkout = yield* funding.checkout(auth, first.id, input());
        const personalAccounts = yield* sql<{
          id: string;
        }>`SELECT id FROM billing_accounts WHERE kind = 'personal' AND owner_user_id = ${owner.user.id}`;
        const personalId = personalAccounts[0]!.id;
        const paymentId = crypto.randomUUID();
        const facts = {
          _tag: "TransactionChanged" as const,
          eventId: crypto.randomUUID(),
          providerEventType: "payment.succeeded",
          providerOccurredAt: new Date().toISOString(),
          providerTransactionId: paymentId,
          amountMinor: 999,
          currency: "USD",
          status: "succeeded",
          metadata: { providerCustomerId: "personal_isolated_customer" },
        };
        const personal = { ...facts, billingOwnerUserId: owner.user.id };
        const agency = {
          ...facts,
          eventId: crypto.randomUUID(),
          billingAccountId: firstView.accountId,
          checkoutIntentId: checkout.intentId,
          claimedOwnerUserId: null,
          providerProductId: null,
          metadata: {
            providerCustomerId: `provider_customer_${firstView.accountId}`,
          },
        };
        const responses = yield* Effect.all(
          [
            applyBillingWebhook(personal).pipe(Effect.provide(Jobs)),
            webhooks.apply(agency),
          ],
          { concurrency: "unbounded" }
        );
        const ledger = yield* sql<{
          billingAccountId: string;
          metadata: Record<string, unknown>;
        }>`SELECT billing_account_id, metadata FROM transactions WHERE provider_transaction_id = ${paymentId}`;
        const cases = yield* sql<{
          billingAccountId: string;
          reason: string;
        }>`SELECT billing_account_id, reason FROM billing_payment_reconciliation WHERE billing_account_id IN (${firstView.accountId}, ${personalId})`;
        return {
          responses,
          ledger,
          cases,
          personalId,
          agencyId: firstView.accountId,
        };
      }).pipe(Effect.provide(App))
    );
    expect(
      result.responses.filter((response) => response.applied)
    ).toHaveLength(1);
    expect(result.ledger).toHaveLength(1);
    expect(result.cases).toHaveLength(1);
    expect(result.cases[0]?.reason).toBe("transaction_account_mismatch");
    expect(result.cases[0]?.billingAccountId).not.toBe(
      result.ledger[0]?.billingAccountId
    );
    expect(result.ledger[0]?.metadata.providerCustomerId).toBe(
      result.ledger[0]?.billingAccountId === result.personalId
        ? "personal_isolated_customer"
        : `provider_customer_${result.agencyId}`
    );
  });

  it("returns only the published identity of the selected financial account", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, sql, auth, first, second } = yield* fixture;
        yield* sql`UPDATE brands SET published=true,display_name='North Press',support_url='https://north.example/help',revision=revision+1 WHERE agency_id=${first.id}`;
        yield* sql`UPDATE brands SET published=true,display_name='South Press',revision=revision+1 WHERE agency_id=${second.id}`;
        yield* sql`DELETE FROM agency_members WHERE agency_id=${first.id}`;
        expect((yield* funding.get(auth, first.id)).brand).toMatchObject({
          displayName: "North Press",
          supportUrl: "https://north.example/help",
        });
        expect((yield* funding.get(auth, second.id)).brand).toMatchObject({
          displayName: "South Press",
          supportUrl: null,
        });
        yield* sql`UPDATE brands SET published=false,revision=revision+1 WHERE agency_id=${first.id}`;
        expect((yield* funding.get(auth, first.id)).brand).toBeNull();
      }).pipe(Effect.provide(App))
    );
  });

  it("keeps brand/customer management separate from live agency financial authority", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, sql, auth, first, firstView } = yield* fixture;
        yield* sql`DELETE FROM agency_members WHERE agency_id = ${first.id}`;
        const financialOnly = yield* funding.get(auth, first.id);
        yield* sql`DELETE FROM billing_account_members WHERE billing_account_id = ${firstView.accountId}`;
        const revoked = yield* funding.get(auth, first.id).pipe(Effect.flip);
        const delegated = yield* funding
          .list({ ...auth, credential: "oauth" })
          .pipe(Effect.flip);
        return { financialOnly, revoked, delegated };
      }).pipe(Effect.provide(App))
    );
    expect(result.financialOnly.status).toBe("unfunded");
    expect(result.revoked._tag).toBe("ForbiddenError");
    expect(result.delegated._tag).toBe("ForbiddenError");
  });

  it("requires an acknowledged fresh start after completed deletion and never restores an old purchase", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, webhooks, sql, auth, first, firstView } =
          yield* fixture;
        const customers = yield* AgencyCustomerService;
        const checkout = yield* funding.checkout(auth, first.id, input());
        const old = activeEvent(firstView.accountId, checkout.intentId);
        yield* webhooks.apply(old);
        yield* sql`UPDATE subscriptions SET monthly_posts = 99, api_requests_per_month = 111, dms_sent = 7, dms_skipped = 3, transcriptions_used = 5 WHERE billing_account_id = ${firstView.accountId}`;
        const cancellationId = crypto.randomUUID();
        yield* sql`INSERT INTO cancellation_requests (id, billing_account_id, provider_subscription_id, status, reason, reference_hash, reference_expires_at, data_deletion_at) VALUES (${cancellationId}, ${firstView.accountId}, ${old.providerSubscriptionId}, 'deleting', 'unused', ${crypto.randomUUID()}, now() + interval '1 day', now() - interval '1 day')`;
        const deletingCheckout = yield* funding
          .checkout(auth, first.id, input())
          .pipe(Effect.flip);
        const deletingCustomer = yield* customers
          .create(auth, first.id, {
            name: "Premature setup",
            idempotencyKey: crypto.randomUUID(),
            grantCreatorAccess: true,
          })
          .pipe(Effect.flip);
        const late = yield* webhooks.apply({
          ...old,
          eventId: crypto.randomUUID(),
        });
        yield* sql`UPDATE cancellation_requests SET status = 'deleted', completed_at = now() WHERE id = ${cancellationId}`;
        // The test operator records a resolved provider-status discrepancy; this
        // is separate from checkout and never performs an automatic refund.
        yield* sql`UPDATE billing_payment_reconciliation SET status = 'resolved', resolution = 'Verified old subscription status; no new payment', resolved_at = now() WHERE billing_account_id = ${firstView.accountId}`;
        const recovery = yield* funding
          .checkout(auth, first.id, { ...input(), purpose: "recovery" })
          .pipe(Effect.flip);
        const unacknowledged = yield* funding
          .checkout(auth, first.id, { ...input(), purpose: "fresh_start" })
          .pipe(Effect.flip);
        const fresh = yield* funding.checkout(auth, first.id, {
          ...input(),
          purpose: "fresh_start",
          acknowledgeDataDeletion: true,
        });
        const now = new Date();
        const event = activeEvent(firstView.accountId, fresh.intentId, {
          providerOccurredAt: now.toISOString(),
          currentPeriodStart: old.currentPeriodStart,
          currentPeriodEnd: new Date(
            now.getTime() + 30 * 86_400_000
          ).toISOString(),
        });
        const applied = yield* webhooks.apply(event);
        const quotaAfterFresh = yield* funding.get(auth, first.id);
        const newCustomer = yield* customers.create(auth, first.id, {
          name: "Fresh empty customer",
          idempotencyKey: crypto.randomUUID(),
          grantCreatorAccess: true,
        });
        const lateOld = yield* webhooks.apply({
          ...old,
          eventId: crypto.randomUUID(),
          providerOccurredAt: new Date(now.getTime() + 1000).toISOString(),
        });
        const active = yield* accountSubscriptionActive(firstView.accountId);
        const history = yield* sql<{
          status: string;
        }>`SELECT status FROM cancellation_requests WHERE id = ${cancellationId}`;
        return {
          deletingCheckout,
          deletingCustomer,
          late,
          recovery,
          unacknowledged,
          applied,
          newCustomer,
          lateOld,
          active,
          history,
          quotaAfterFresh,
        };
      }).pipe(Effect.provide(App))
    );
    expect(result.deletingCheckout._tag).toBe("ConflictError");
    expect(result.deletingCustomer._tag).toBe("ConflictError");
    expect(result.late.reconciled).toBe(true);
    expect(result.recovery._tag).toBe("ConflictError");
    expect(result.unacknowledged._tag).toBe("ConflictError");
    expect(result.applied.applied).toBe(true);
    expect(result.newCustomer.billingStatus).toBe("active");
    expect(result.quotaAfterFresh.usage).toMatchObject({
      monthlyPosts: 0,
      apiRequestsPerMonth: 0,
      dmsSent: 0,
      dmsSkipped: 0,
      transcriptionsUsed: 0,
    });
    expect(result.lateOld.reconciled).toBe(true);
    expect(result.active).toBe(true);
    expect(result.history[0]!.status).toBe("deleted");
  });

  it("blocks checkout for unresolved historical provider operations", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { funding, sql, auth, first, firstView } = yield* fixture;
        yield* sql`INSERT INTO cancellation_requests (id, billing_account_id, provider_subscription_id, status, reason, reference_hash, reference_expires_at, provider_operation, operation_token, operation_started_at)
        VALUES (${crypto.randomUUID()}, ${firstView.accountId}, ${crypto.randomUUID()}, 'reactivated', 'unused', ${crypto.randomUUID()}, now() + interval '1 day', 'offer', ${crypto.randomUUID()}::uuid, now())`;
        return yield* funding
          .checkout(auth, first.id, input())
          .pipe(Effect.flip);
      }).pipe(Effect.provide(App))
    );
    expect(result._tag).toBe("ConflictError");
    expect(createCustomer).not.toHaveBeenCalled();
  });

  it("serializes customer capacity at the existing team-plan limit", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { auth, first } = yield* fixture;
        const customers = yield* AgencyCustomerService;
        for (const name of [
          "First capacity customer",
          "Second capacity customer",
        ]) {
          yield* customers.create(auth, first.id, {
            name,
            idempotencyKey: crypto.randomUUID(),
            grantCreatorAccess: false,
          });
        }
        const concurrent = yield* Effect.all(
          [1, 2, 3].map((index) =>
            customers
              .create(auth, first.id, {
                name: `Last slot ${index}`,
                idempotencyKey: crypto.randomUUID(),
                grantCreatorAccess: false,
              })
              .pipe(Effect.result)
          ),
          { concurrency: "unbounded" }
        );
        const list = yield* customers.list(auth, first.id);
        return { concurrent, list };
      }).pipe(Effect.provide(App))
    );
    expect(
      result.concurrent.filter((value) => value._tag === "Success")
    ).toHaveLength(1);
    expect(result.list.data).toHaveLength(3);
  });

  it("counts explicit all-customer members before any customer exists and serializes the final seat", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { identity, auth, first } = yield* fixture;
        const customers = yield* AgencyCustomerService;
        for (let index = 0; index < 8; index++) {
          const client = yield* identity.resolve({
            sub: `seat_${crypto.randomUUID()}`,
          });
          const invite = yield* customers.invite(auth, first.id, {
            email: `client${index}@example.test`,
            role: "viewer",
            scope: "all",
            workspaceIds: [],
          });
          yield* customers.accept(session(client.user.id), invite.token);
        }
        const attempts = [];
        for (const index of [1, 2]) {
          const client = yield* identity.resolve({
            sub: `last_seat_${crypto.randomUUID()}`,
          });
          const invite = yield* customers.invite(auth, first.id, {
            email: `last${index}@example.test`,
            role: "viewer",
            scope: "all",
            workspaceIds: [],
          });
          attempts.push(
            customers
              .accept(session(client.user.id), invite.token)
              .pipe(Effect.result)
          );
        }
        return yield* Effect.all(attempts, { concurrency: "unbounded" });
      }).pipe(Effect.provide(App))
    );
    expect(result.filter((value) => value._tag === "Success")).toHaveLength(1);
    expect(result.filter((value) => value._tag === "Failure")).toHaveLength(1);
  });
});
