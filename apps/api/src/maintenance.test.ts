import {
  AgentWorkspaceService,
  MaintenanceScheduler,
  WorkspaceFileService,
} from "@delulu/services";
import { Effect, Layer } from "effect";
import { describe, expect, it, vi } from "vitest";
import { maintenanceResponse, runMaintenance } from "./maintenance";

const services = (input: {
  readonly agents: () => Effect.Effect<unknown>;
  readonly files: () => Effect.Effect<number>;
  readonly due: (jobKey: string) => boolean;
  readonly complete: () => Effect.Effect<void>;
  readonly fail: () => Effect.Effect<void>;
}) =>
  Layer.mergeAll(
    Layer.succeed(AgentWorkspaceService, {
      runMaintenance: input.agents,
    } as never),
    Layer.succeed(WorkspaceFileService, {
      runDeletionCleanup: input.files,
    } as never),
    Layer.succeed(MaintenanceScheduler, {
      claim: ({ jobKey }) => Effect.succeed(input.due(jobKey)),
      complete: input.complete,
      fail: input.fail,
    })
  );

it.each([
  true,
  false,
])("runs agent recovery only when its lease is acquired: %s", async (due) => {
  const run = vi.fn(() =>
    Effect.succeed({ approvalsExpired: 0, runsTimedOut: 0 })
  );
  const complete = vi.fn(() => Effect.void);
  await runMaintenance(
    services({
      agents: run,
      files: () => Effect.succeed(0),
      due: (jobKey) => jobKey === "agent-runtime-maintenance" && due,
      complete,
      fail: () => Effect.void,
    })
  );
  expect(run).toHaveBeenCalledTimes(due ? 1 : 0);
  expect(complete).toHaveBeenCalledTimes(due ? 1 : 0);
  if (due) {
    expect(complete).toHaveBeenCalledWith({
      jobKey: "agent-runtime-maintenance",
      intervalSeconds: 30,
    });
  }
});

it("releases the recovery lease after failure", async () => {
  const fail = vi.fn(() => Effect.void);
  const complete = vi.fn(() => Effect.void);
  await runMaintenance(
    services({
      agents: () => Effect.die("test failure"),
      files: () => Effect.succeed(0),
      due: (jobKey) => jobKey === "agent-runtime-maintenance",
      complete,
      fail,
    })
  );
  expect(fail).toHaveBeenCalledWith({ jobKey: "agent-runtime-maintenance" });
  expect(complete).not.toHaveBeenCalled();
});

it("sweeps abandoned workspace file uploads under its own lease even after agent recovery fails", async () => {
  const sweep = vi.fn(() => Effect.succeed(3));
  const fail = vi.fn(() => Effect.void);
  const complete = vi.fn(() => Effect.void);
  await runMaintenance(
    services({
      agents: () => Effect.die("test failure"),
      files: sweep,
      due: () => true,
      complete,
      fail,
    })
  );
  expect(sweep).toHaveBeenCalledWith(100);
  expect(fail).toHaveBeenCalledWith({ jobKey: "agent-runtime-maintenance" });
  expect(complete).toHaveBeenCalledWith({
    jobKey: "workspace-file-cleanup",
    intervalSeconds: 300,
  });
});

it("releases the workspace file cleanup lease after failure", async () => {
  const fail = vi.fn(() => Effect.void);
  const complete = vi.fn(() => Effect.void);
  await runMaintenance(
    services({
      agents: () => Effect.succeed({ approvalsExpired: 0, runsTimedOut: 0 }),
      files: () => Effect.die("test failure"),
      due: (jobKey) => jobKey === "workspace-file-cleanup",
      complete,
      fail,
    })
  );
  expect(fail).toHaveBeenCalledWith({ jobKey: "workspace-file-cleanup" });
  expect(complete).not.toHaveBeenCalled();
});

describe("API cutover maintenance", () => {
  it.each([
    undefined,
    "false",
    "",
  ])("does not affect normal traffic (%s)", (flag) => {
    expect(
      maintenanceResponse(new Request("https://api.test/v1/posts"), flag)
    ).toBeNull();
  });

  it.each([
    "/v1/posts",
    "/v1/connections/callback/linkedin?code=test",
    "/health",
    "/internal/jobs/",
    "/internal/jobs/other",
  ])("blocks %s without invoking application handlers", async (path) => {
    const response = maintenanceResponse(
      new Request(`https://api.test${path}`),
      "true"
    );
    expect(response?.status).toBe(503);
    expect(response?.headers.get("retry-after")).toBe("60");
    expect(response?.headers.get("cache-control")).toBe("no-store");
    expect(await response?.json()).toEqual({
      error: "maintenance",
      message:
        "The API is temporarily paused for maintenance. Please retry shortly.",
    });
  });

  it("leaves the exact transfer endpoint to its existing authentication handler", () => {
    expect(
      maintenanceResponse(
        new Request("https://api.test/internal/jobs", { method: "POST" }),
        "true"
      )
    ).toBeNull();
  });
});
