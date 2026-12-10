import {
  AgentWorkspaceService,
  MaintenanceScheduler,
  WorkspaceFileService,
} from "@delulu/services";
import { Effect, type Layer } from "effect";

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

/** Agent expiry recovery and abandoned upload cleanup; publishing and lifecycle use JobExecutor. */
export const runMaintenance = (
  layer: Layer.Layer<
    AgentWorkspaceService | MaintenanceScheduler | WorkspaceFileService
  >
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
