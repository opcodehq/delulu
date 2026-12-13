import { makeTokenCipher, TokenCipher } from "@delulu/core";
import type { metaTestDatabase } from "@delulu/db/testing/meta-advertising";
import { Effect, Layer } from "effect";
import type { SqlClient } from "effect/sql";
import { AuthorizationService } from "../../src/authorization";
import { DeploymentConfig } from "../../src/deployment";
import { EntitlementPolicy } from "../../src/entitlements";
import { IdentityService } from "../../src/identity";
import { MembershipService } from "../../src/membership";
import { WorkspaceAccessService } from "../../src/workspace-access";
export function advertisingRunner(
  pg: ReturnType<typeof metaTestDatabase>["pg"]
) {
  const policy = EntitlementPolicy.layer.pipe(
    Layer.provide(
      DeploymentConfig.layer({
        mode: "self_hosted",
        registrationEnabled: true,
        version: "test",
        communityApiRatePerMinute: 120,
      })
    )
  );
  const layer = Layer.mergeAll(
    WorkspaceAccessService.layer.pipe(
      Layer.provide([
        MembershipService.layer,
        AuthorizationService.layer,
        policy,
      ])
    ),
    IdentityService.layer,
    Layer.succeed(TokenCipher, makeTokenCipher("meta-test-secret"))
  ).pipe(Layer.provideMerge(pg));
  const run = <A, E>(
    program: Effect.Effect<
      A,
      E,
      | WorkspaceAccessService
      | TokenCipher
      | IdentityService
      | SqlClient.SqlClient
    >
  ) => Effect.runPromise(program.pipe(Effect.provide(layer)));

  return run;
}
