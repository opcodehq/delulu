import { Effect, Layer } from "effect";
import { AuthConfig } from "../../src/config";
import { DeploymentConfig } from "../../src/deployment";
import { EntitlementPolicy } from "../../src/entitlements";
import { JobService } from "../../src/jobs";
import { QuotaGuard } from "../../src/quota";
import { PooledQuotaReservations } from "../../src/quota-reservations";

const deployment = DeploymentConfig.layer({
  mode: "self_hosted",
  registrationEnabled: true,
  version: "integration",
  communityApiRatePerMinute: 120,
});
export const productTestAuthConfig = Layer.succeed(
  AuthConfig,
  AuthConfig.of({
    clerkIssuer: "",
    clerkJwtKey: "",
    asIssuer: "https://api.example.test",
    apiResource: "https://api.example.test",
    appBaseUrl: "https://app.example.test",
  })
);
export const productTestJobs = Layer.succeed(
  JobService,
  JobService.of({
    enqueue: () => Effect.succeed("unused-quota-job"),
    cancel: () => Effect.void,
  })
);
export const communityProductQuota = QuotaGuard.layer.pipe(
  Layer.provide([
    EntitlementPolicy.layer.pipe(Layer.provide(deployment)),
    PooledQuotaReservations.layer.pipe(
      Layer.provide([productTestAuthConfig, productTestJobs])
    ),
    productTestAuthConfig,
  ])
);
