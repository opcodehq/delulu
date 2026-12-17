import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  OpenApi,
} from "effect/http-api";
import {
  ConflictErrorResponse,
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ProviderUnavailableErrorResponse,
} from "./errors";
import { Authentication } from "./middleware";

export const CompletionType = Schema.Literals([
  "post.completed",
  "analytics.completed",
]);
export type CompletionType = typeof CompletionType.Type;
export const CompletionId = Schema.String.check(
  Schema.isPattern(/^evt_[a-zA-Z0-9_-]{1,180}$/)
);
export const DeliveryAttemptId = Schema.String.check(
  Schema.isPattern(/^atmpt_[a-zA-Z0-9_-]{1,180}$/)
);
export const DeliveryCursor = Schema.String.check(
  Schema.isPattern(/^[!-~]{1,512}$/)
);
export const CompletionPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: CompletionId,
      type: CompletionType,
      timestamp: Schema.String,
    })
  ),
  nextCursor: Schema.NullOr(DeliveryCursor),
});
export const AttemptPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: DeliveryAttemptId,
      endpointId: Schema.String,
      timestamp: Schema.String,
      status: Schema.Literals(["succeeded", "pending", "failed", "sending"]),
      trigger: Schema.Literals(["scheduled", "manual"]),
      httpStatus: Schema.NullOr(Schema.Int),
      durationMs: Schema.Int,
    })
  ),
  nextCursor: Schema.NullOr(DeliveryCursor),
});
export const ReplayReceipt = Schema.Struct({
  accepted: Schema.Literal(true),
  eventId: CompletionId,
  attemptId: DeliveryAttemptId,
});
const workspace = { workspaceId: Schema.String, eventType: CompletionType };
const event = { ...workspace, eventId: CompletionId };
const query = { cursor: Schema.optional(DeliveryCursor) };
const error = [
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ProviderUnavailableErrorResponse,
];
export const WorkspaceWebhooksGroup = HttpApiGroup.make("workspaceWebhooks")
  .add(
    HttpApiEndpoint.get("events", "/events", {
      params: workspace,
      query,
      success: CompletionPage,
      error,
    }).annotate(
      OpenApi.Summary,
      "List completion events handed to the delivery service"
    ),
    HttpApiEndpoint.get("attempts", "/events/:eventId/attempts", {
      params: event,
      query,
      success: AttemptPage,
      error,
    }).annotate(
      OpenApi.Summary,
      "Inspect delivery attempts without exposing endpoint URLs or bodies"
    ),
    HttpApiEndpoint.post("replay", "/events/:eventId/replay", {
      params: event,
      payload: Schema.Struct({ attemptId: DeliveryAttemptId }),
      success: ReplayReceipt,
      error: [...error, ConflictErrorResponse],
    }).annotate(
      OpenApi.Summary,
      "Request redelivery of a failed attempt to the same endpoint"
    )
  )
  .annotate(HttpApi.RedactedNames, { query: ["cursor"] })
  .middleware(Authentication)
  .prefix("/v1/workspaces/:workspaceId/webhooks/:eventType")
  .annotate(OpenApi.Title, "Workspace webhooks");
