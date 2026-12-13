import {
  CompletionId,
  CompletionType,
  DeliveryAttemptId,
  DeliveryCursor,
} from "@delulu/contracts";
import { Schema } from "effect";
import type { ApiClient } from "./client.js";
import { identifier } from "./command-input.js";
import type { EffectRunner } from "./effect.js";

function page(cursor?: string) {
  if (cursor === undefined) {
    return {};
  }
  if (!Schema.is(DeliveryCursor)(cursor)) {
    throw new Error("Invalid webhook cursor");
  }
  return { cursor };
}

export function webhookCommands(
  client: ApiClient,
  run: EffectRunner["run"],
  workspaceId: string,
  eventType: string
) {
  if (!Schema.is(CompletionType)(eventType)) {
    throw new Error("Choose post.completed or analytics.completed");
  }
  const params = { workspaceId: identifier(workspaceId), eventType };
  function event(eventId: string) {
    if (!Schema.is(CompletionId)(eventId)) {
      throw new Error("Invalid completion event ID");
    }
    return { ...params, eventId };
  }
  const api = client.workspaceWebhooks;
  return {
    events: (cursor?: string) =>
      run(api.events({ params, query: page(cursor) })),
    attempts: (eventId: string, cursor?: string) =>
      run(api.attempts({ params: event(eventId), query: page(cursor) })),
    replay: (eventId: string, attemptId: string) => {
      if (!Schema.is(DeliveryAttemptId)(attemptId)) {
        throw new Error("Invalid delivery attempt ID");
      }
      return run(
        api.replay({ params: event(eventId), payload: { attemptId } })
      );
    },
  };
}
