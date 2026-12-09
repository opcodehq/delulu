import type { ApiClient } from "@delulu/client";
import type { Effect } from "effect";

type CancellationView = Extract<
  Effect.Success<ReturnType<ApiClient["agencyCancellations"]["cancellation"]>>,
  { readonly impact: unknown }
>;

export interface CancellationFixtureConfig {
  cancellationStates?: Record<
    string,
    | "unfunded"
    | "active"
    | "scheduled"
    | "effective"
    | "deleting"
    | "deleted"
    | "pending"
  >;
  cancellationWrites?: { path: string; payload: unknown }[];
}
const cancellationPath =
  /^\/v1\/(?:agencies|workspaces)\/([^/]+)\/billing\/cancellation(?:\/(.*))?$/;
export function createCancellationFixtures(config: CancellationFixtureConfig) {
  const values = new Map<string, CancellationView>();
  return (path: string, method: string, payload: Record<string, unknown>) => {
    const match = cancellationPath.exec(path);
    if (!match) {
      return null;
    }
    const scope = match[1]!;
    const action = match[2];
    let view = values.get(scope);
    if (!view) {
      const state = config.cancellationStates?.[scope] ?? "active";
      view = {
        id: ["active", "unfunded"].includes(state) ? null : `request-${scope}`,
        status: ["active", "unfunded"].includes(state)
          ? null
          : state === "pending"
            ? "open"
            : state,
        reason: null,
        comment: null,
        currentPeriodEnd: "2026-12-31T00:00:00.000Z",
        dataDeletionAt: "2027-03-01T00:00:00.000Z",
        impact: {
          workspaces: 1,
          members: 2,
          posts: 4,
          scheduledPosts: 1,
          articles: 3,
          scheduledArticles: 1,
          cmsConnections: 1,
          workspaceFiles: 2,
          automations: 1,
          connections: 1,
          apiKeys: 1,
          mediaItems: 1,
          mediaBytes: 100,
          automationContacts: 0,
          automationRuns: 0,
          transcriptions: 0,
          workspaceNames: [`${scope} customer workspace`],
        },
        canOfferSave: false,
        offerAmountMinor: null,
        offerCurrency: null,
        calendarReference: null,
        calendarBookingAt: null,
        recoveryUrl: null,
        canManageCancellation: state !== "unfunded",
        pendingOperation:
          state === "pending"
            ? { kind: "schedule", startedAt: "2026-12-08T00:00:00.000Z" }
            : null,
      };
      values.set(scope, view);
    }
    if (method !== "GET") {
      config.cancellationWrites ??= [];
      config.cancellationWrites.push({ path, payload });
      if (action === "start") {
        view = {
          ...view,
          id: `request-${scope}`,
          status: "open",
          reason: payload.reason as CancellationView["reason"],
        };
      } else if (action?.endsWith("/schedule")) {
        view = { ...view, status: "scheduled" };
      } else if (action?.endsWith("/reactivate")) {
        view = { ...view, id: null, status: null };
      }
      values.set(scope, view);
    }
    return { body: view, status: 200 };
  };
}
