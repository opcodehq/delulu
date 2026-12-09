import {
  Api,
  ConflictError,
  type NotFoundError,
  type ValidationError,
} from "@delulu/contracts";
import { CurrentAuth } from "@delulu/core";
import {
  type Automation,
  AutomationPersistenceError,
  automationTriggerTargetMode,
} from "@delulu/core/domain/automation";
import { timestampToWire } from "@delulu/core/kernel/time";
import {
  AutomationService,
  LifecycleService,
  WorkspaceAccessService,
} from "@delulu/services";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./auth-middleware";

const page = (query: {
  readonly limit?: number;
  readonly offset?: number;
}) => ({
  limit: Math.min(100, Math.max(1, query.limit ?? 20)),
  offset: Math.max(0, query.offset ?? 0),
});

const view = (automation: Automation) => ({
  id: automation.id,
  workspaceId: automation.workspaceId,
  connectionId: automation.connectionId,
  platform: automation.platform,
  category: automation.category,
  name: automation.name,
  description: automation.description,
  enabled: automation.enabled,
  triggers: automation.triggers.map((trigger) => ({
    ...trigger,
    targetMode: automationTriggerTargetMode(trigger),
  })),
  steps: automation.steps,
  notes: automation.notes,
  nodePositions: automation.nodePositions,
  totalTriggered: automation.totalTriggered,
  totalDmsSent: automation.totalDmsSent,
  totalFailed: automation.totalFailed,
  createdAt: timestampToWire(automation.createdAt),
  updatedAt: timestampToWire(automation.updatedAt),
});

const exposePersistence = <A>(
  effect: Effect.Effect<
    A,
    AutomationPersistenceError | NotFoundError | ConflictError | ValidationError
  >
): Effect.Effect<A, NotFoundError | ConflictError | ValidationError> =>
  effect.pipe(
    Effect.catchIf(
      (error): error is AutomationPersistenceError =>
        error instanceof AutomationPersistenceError,
      (error) =>
        new ConflictError({ message: error.message, resource: "automation" })
    )
  );

export const AutomationHandlers = HttpApiBuilder.group(
  Api,
  "automations",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* AutomationService;
    const workspaces = yield* WorkspaceAccessService;
    const lifecycle = yield* LifecycleService;
    const requireAccess = Effect.fn("AutomationHandlers.requireAccess")(
      function* (
        workspaceId: string,
        scope: "accounts:read" | "accounts:write"
      ) {
        const auth = yield* CurrentAuth;
        return yield* workspaces.require({ workspaceId, auth, scope });
      }
    );
    return handlers
      .handle(
        "list",
        Effect.fn("AutomationHandlers.list")(function* ({ params, query }) {
          const access = yield* requireAccess(
            params.workspaceId,
            "accounts:read"
          );
          const paging = page(query);
          const result = yield* exposePersistence(
            service.list(
              access.workspaceId,
              paging.limit,
              paging.offset,
              params.platform,
              params.category
            )
          );
          return { ...result, data: result.data.map(view) };
        })
      )
      .handle(
        "create",
        Effect.fn("AutomationHandlers.create")(function* ({ params, payload }) {
          const access = yield* requireAccess(
            params.workspaceId,
            "accounts:write"
          );
          const created = yield* exposePersistence(
            service.create(access.workspaceId, {
              ...payload,
              platform: params.platform,
              category: params.category,
            })
          );
          yield* lifecycle.syncWorkspace({
            workspaceId: access.workspaceId,
            event: "automation_created",
            idempotencyKey: `automation-created:${created.id}`,
          });
          return view(created);
        })
      )
      .handle(
        "get",
        Effect.fn("AutomationHandlers.get")(function* ({ params }) {
          const access = yield* requireAccess(
            params.workspaceId,
            "accounts:read"
          );
          return view(
            yield* exposePersistence(
              service.get(
                access.workspaceId,
                params.id,
                params.platform,
                params.category
              )
            )
          );
        })
      )
      .handle(
        "update",
        Effect.fn("AutomationHandlers.update")(function* ({ params, payload }) {
          const access = yield* requireAccess(
            params.workspaceId,
            "accounts:write"
          );
          yield* exposePersistence(
            service.get(
              access.workspaceId,
              params.id,
              params.platform,
              params.category
            )
          );
          return view(
            yield* exposePersistence(
              service.update(access.workspaceId, params.id, payload)
            )
          );
        })
      )
      .handle(
        "remove",
        Effect.fn("AutomationHandlers.remove")(function* ({ params }) {
          const access = yield* requireAccess(
            params.workspaceId,
            "accounts:write"
          );
          yield* exposePersistence(
            service.get(
              access.workspaceId,
              params.id,
              params.platform,
              params.category
            )
          );
          yield* exposePersistence(
            service.remove(access.workspaceId, params.id)
          );
          yield* lifecycle.syncWorkspace({
            workspaceId: access.workspaceId,
            event: "automation_deleted",
            idempotencyKey: `automation-deleted:${params.id}`,
          });
          return { deleted: true };
        })
      )
      .handle(
        "runs",
        Effect.fn("AutomationHandlers.runs")(function* ({ params, query }) {
          const access = yield* requireAccess(
            params.workspaceId,
            "accounts:read"
          );
          const paging = page(query);
          return yield* exposePersistence(
            service.listRuns(
              access.workspaceId,
              paging.limit,
              paging.offset,
              params.platform,
              params.category,
              query.automationId
            )
          );
        })
      )
      .handle(
        "inbox",
        Effect.fn("AutomationHandlers.inbox")(function* ({ params, query }) {
          const access = yield* requireAccess(
            params.workspaceId,
            "accounts:read"
          );
          const paging = page(query);
          return yield* exposePersistence(
            service.inbox(
              access.workspaceId,
              paging.limit,
              paging.offset,
              params.platform,
              params.category
            )
          );
        })
      );
  })
).pipe(Layer.provide(AuthenticationLive));
