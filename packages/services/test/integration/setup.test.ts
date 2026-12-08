import { ConflictError } from "@delulu/contracts";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { ClerkAdminService } from "../../src/clerk-admin";
import { DeploymentConfig } from "../../src/deployment";
import { EntitlementPolicy } from "../../src/entitlements";
import { IdentityService } from "../../src/identity";
import { SetupService } from "../../src/setup";
import { provisionPaidSubscription } from "./paid-subscription";

const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: true,
});

const Deployment = DeploymentConfig.layer({
  mode: "hosted",
  registrationEnabled: true,
  version: "test",
  communityApiRatePerMinute: 120,
});
const Entitlements = EntitlementPolicy.layer.pipe(Layer.provide(Deployment));

describe("SetupService", () => {
  it("persists completion and requires its metadata mirror before succeeding", async () => {
    let metadataAvailable = false;
    const ClerkAdmin = Layer.succeed(
      ClerkAdminService,
      ClerkAdminService.of({
        invite: () => Effect.succeed({ id: "invitation_test" }),
        updateMembership: () => Effect.void,
        removeMembership: () => Effect.void,
        updateUserPublicMetadata: () =>
          metadataAvailable
            ? Effect.void
            : Effect.fail(
                new ConflictError({
                  message: "Identity metadata is unavailable",
                  resource: "user_metadata",
                })
              ),
      })
    );
    const Setup = SetupService.layer.pipe(
      Layer.provide([ClerkAdmin, Entitlements])
    );
    const AppLayer = Layer.mergeAll(IdentityService.layer, Setup).pipe(
      Layer.provideMerge(Pg)
    );
    const program = Effect.gen(function* () {
      const identity = yield* IdentityService;
      const setup = yield* SetupService;
      const sql = yield* SqlClient.SqlClient;
      const resolved = yield* identity.resolve({
        sub: `setup_${crypto.randomUUID()}`,
      });
      const workspaceId = resolved.personalWorkspace!.id;
      yield* setup.updateGoal({ userId: resolved.user.id, goal: "publish" });
      yield* setup.updateOptionalSteps({
        userId: resolved.user.id,
        optionalSteps: { ready: "completed" },
      });
      yield* setup.updateGoal({ userId: resolved.user.id, goal: "auto_dm" });
      const switchedGoal = yield* setup.status(workspaceId, resolved.user.id);
      yield* setup.updateGoal({ userId: resolved.user.id, goal: "publish" });
      yield* sql`INSERT INTO connections
        (id, workspace_id, platform, profile_id, access_token, cipher_version)
        VALUES (${`connection_${crypto.randomUUID()}`}, ${workspaceId},
          'THREADS', ${`profile_${crypto.randomUUID()}`}, 'opaque', 'v1')`;
      const resetReady = yield* setup.status(workspaceId, resolved.user.id);
      yield* setup.updateOptionalSteps({
        userId: resolved.user.id,
        optionalSteps: { ready: "completed" },
      });

      const unpaid = yield* setup
        .complete(workspaceId, resolved.user.id)
        .pipe(Effect.exit);
      yield* provisionPaidSubscription(resolved.user.id);
      const unavailable = yield* setup
        .complete(workspaceId, resolved.user.id)
        .pipe(Effect.exit);
      metadataAvailable = true;
      yield* setup.complete(workspaceId, resolved.user.id);
      const status = yield* setup.status(workspaceId, resolved.user.id);

      return { resetReady, switchedGoal, unpaid, unavailable, status };
    });

    const result = await Effect.runPromise(
      program.pipe(Effect.provide(AppLayer))
    );
    expect(result.unpaid._tag).toBe("Failure");
    expect(result.unavailable._tag).toBe("Failure");
    expect(result.switchedGoal.webStep).toBe("connect");
    expect(result.resetReady.webStep).toBe("ready");
    expect(result.status.onboardingComplete).toBe(true);
    expect(result.status.subscription).toEqual({
      plan: "ECHO",
      status: "active",
      paid: true,
    });
  });

  it("allows the connection step to be skipped but still requires payment", async () => {
    const ClerkAdmin = Layer.succeed(
      ClerkAdminService,
      ClerkAdminService.of({
        invite: () => Effect.succeed({ id: "invitation_test" }),
        updateMembership: () => Effect.void,
        removeMembership: () => Effect.void,
        updateUserPublicMetadata: () => Effect.void,
      })
    );
    const Setup = SetupService.layer.pipe(
      Layer.provide([ClerkAdmin, Entitlements])
    );
    const AppLayer = Layer.mergeAll(IdentityService.layer, Setup).pipe(
      Layer.provideMerge(Pg)
    );
    const program = Effect.gen(function* () {
      const identity = yield* IdentityService;
      const setup = yield* SetupService;
      const resolved = yield* identity.resolve({
        sub: `setup_skip_${crypto.randomUUID()}`,
      });
      const workspaceId = resolved.personalWorkspace!.id;
      yield* setup.updateGoal({
        userId: resolved.user.id,
        goal: "auto_dm",
      });
      yield* setup.updateOptionalSteps({
        userId: resolved.user.id,
        optionalSteps: {
          connect: "skipped",
          ready: "skipped",
        },
      });
      const skipped = yield* setup.status(workspaceId, resolved.user.id);
      const unpaid = yield* setup
        .complete(workspaceId, resolved.user.id)
        .pipe(Effect.exit);
      yield* provisionPaidSubscription(resolved.user.id);
      yield* setup.complete(workspaceId, resolved.user.id);
      const complete = yield* setup.status(workspaceId, resolved.user.id);
      return { complete, skipped, unpaid };
    });

    const result = await Effect.runPromise(
      program.pipe(Effect.provide(AppLayer))
    );
    expect(result.skipped.webStep).toBe("plan");
    expect(result.skipped.outstandingAction).toBe("complete_payment");
    expect(result.unpaid._tag).toBe("Failure");
    expect(result.complete.onboardingComplete).toBe(true);
  });

  it("requires ready review when an account is connected after skipping", async () => {
    const ClerkAdmin = Layer.succeed(
      ClerkAdminService,
      ClerkAdminService.of({
        invite: () => Effect.succeed({ id: "invitation_test" }),
        updateMembership: () => Effect.void,
        removeMembership: () => Effect.void,
        updateUserPublicMetadata: () => Effect.void,
      })
    );
    const Setup = SetupService.layer.pipe(
      Layer.provide([ClerkAdmin, Entitlements])
    );
    const AppLayer = Layer.mergeAll(IdentityService.layer, Setup).pipe(
      Layer.provideMerge(Pg)
    );
    const program = Effect.gen(function* () {
      const identity = yield* IdentityService;
      const setup = yield* SetupService;
      const sql = yield* SqlClient.SqlClient;
      const resolved = yield* identity.resolve({
        sub: `setup_connect_after_skip_${crypto.randomUUID()}`,
      });
      const workspaceId = resolved.personalWorkspace!.id;
      yield* setup.updateGoal({
        userId: resolved.user.id,
        goal: "auto_dm",
      });
      yield* setup.updateOptionalSteps({
        userId: resolved.user.id,
        optionalSteps: {
          connect: "skipped",
          ready: "skipped",
        },
      });
      yield* sql`INSERT INTO connections
        (id, workspace_id, platform, profile_id, access_token, cipher_version)
        VALUES (${`connection_${crypto.randomUUID()}`}, ${workspaceId},
          'INSTAGRAM', ${`profile_${crypto.randomUUID()}`}, 'opaque', 'v1')`;
      yield* provisionPaidSubscription(resolved.user.id);

      const connected = yield* setup.status(workspaceId, resolved.user.id);
      const reviewRequired = yield* setup
        .complete(workspaceId, resolved.user.id)
        .pipe(Effect.flip);
      yield* setup.updateOptionalSteps({
        userId: resolved.user.id,
        optionalSteps: { ready: "completed" },
      });
      yield* setup.complete(workspaceId, resolved.user.id);

      return {
        connected,
        reviewRequired,
      };
    });

    const result = await Effect.runPromise(
      program.pipe(Effect.provide(AppLayer))
    );
    expect(result.connected.webStep).toBe("ready");
    expect(result.reviewRequired.resource).toBe("onboarding_ready");
  });
});
