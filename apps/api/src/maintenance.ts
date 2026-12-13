import {
  AgentWorkspaceService,
  MaintenanceScheduler,
  WorkspaceFileService,
} from "@delulu/services";
import { recheckDomains } from "@delulu/services/private-brand-domains";
import { retireGoogleAdsCredentials } from "@delulu/services/private-google-advertising";
import { retireMetaCredentials } from "@delulu/services/private-meta-advertising";
import { Effect, type Layer, Redacted, Schema } from "effect";
import type { Env } from "./env";

/** Each task holds its own lease, so one failing task never delays another. */
const runTask = <R>(
  jobKey: string,
  intervalSeconds: number,
  task: () => Effect.Effect<unknown, unknown, R>
) =>
  Effect.gen(function* () {
    const scheduler = yield* MaintenanceScheduler;
    if (!(yield* scheduler.claim({ jobKey }))) {
      return;
    }
    const result = yield* Effect.exit(Effect.suspend(task));
    if (result._tag === "Success") {
      yield* scheduler.complete({ jobKey, intervalSeconds });
    } else {
      yield* scheduler.fail({ jobKey });
      yield* Effect.logError("Maintenance task failed", {
        jobKey,
        cause: result.cause,
      });
    }
  });

const domainBindings = Schema.fromJsonString(
  Schema.Struct({
    zoneId: Schema.String,
    reservedRoots: Schema.Array(Schema.String),
    target: Schema.String,
    hostnameIds: Schema.Record(Schema.String, Schema.String),
  })
);

// Each provider has its own proposal schema and can be released separately.
// Remove the rollout switches once the schemas are required on all installs.
export const integrationMaintenance = (
  options: Pick<
    Env,
    | "GOOGLE_ADS_CLEANUP"
    | "META_ADS_CLEANUP"
    | "BRAND_DOMAIN_RECHECKS"
    | "BRAND_DOMAIN_READ_TOKEN"
  >
) =>
  Effect.gen(function* () {
    if (options.GOOGLE_ADS_CLEANUP === "true") {
      yield* runTask(
        "google-ads-credential-cleanup",
        60,
        retireGoogleAdsCredentials
      );
    }
    if (options.META_ADS_CLEANUP === "true") {
      yield* runTask("meta-ads-credential-cleanup", 60, retireMetaCredentials);
    }
    const bindings = options.BRAND_DOMAIN_RECHECKS;
    const token = options.BRAND_DOMAIN_READ_TOKEN?.trim();
    if (bindings && token) {
      yield* runTask("brand-domain-rechecks", 30, () =>
        Effect.gen(function* () {
          const config = yield* Schema.decodeUnknownEffect(domainBindings)(
            bindings
          ).pipe(
            Effect.mapError(
              () => new Error("Invalid brand domain configuration")
            )
          );
          yield* recheckDomains({
            ...config,
            hostnameIds: new Map(Object.entries(config.hostnameIds)),
            token: Redacted.make(token),
          });
        })
      );
    }
  });

/** Agent expiry recovery and abandoned upload cleanup; publishing and lifecycle use JobExecutor. */
export const runMaintenance = <R = never>(
  layer: Layer.Layer<
    AgentWorkspaceService | MaintenanceScheduler | WorkspaceFileService | R
  >,
  integrations?: Effect.Effect<void, never, R | MaintenanceScheduler>
): Promise<void> =>
  Effect.gen(function* () {
    const agents = yield* AgentWorkspaceService;
    const files = yield* WorkspaceFileService;
    yield* runTask("agent-runtime-maintenance", 30, () =>
      agents.runMaintenance()
    );
    // Releases storage held by uploads that expired without completing.
    yield* runTask("workspace-file-cleanup", 300, () =>
      files.runDeletionCleanup(100)
    );
    if (integrations) {
      yield* integrations;
    }
  }).pipe(Effect.provide(layer), Effect.runPromise);

/** Block even GET callbacks during cutover; the transfer route authenticates itself. */
export function maintenanceResponse(
  request: Request,
  flag: string | undefined
): Response | null {
  if (flag !== "true" || new URL(request.url).pathname === "/internal/jobs") {
    return null;
  }
  return Response.json(
    {
      error: "maintenance",
      message:
        "The API is temporarily paused for maintenance. Please retry shortly.",
    },
    {
      status: 503,
      headers: { "retry-after": "60", "cache-control": "no-store" },
    }
  );
}
