import type { AnalyticsCompletion, PostCompletion } from "@delulu/core";
import { Context, Effect, Equal, Redacted } from "effect";
import { SqlClient } from "effect/sql";

export const WorkspaceWebhookConfig = Context.Reference<{
  readonly analyticsWorkspaceIds?: ReadonlySet<string>;
  readonly workspaceIds: ReadonlySet<string>;
  readonly token: Redacted.Redacted<string> | undefined;
}>("@delulu/services/WorkspaceWebhookConfig", {
  defaultValue: () => ({ workspaceIds: new Set<string>(), token: undefined }),
});

// Use the same region mapping as the installed Svix client. Never take a host
// or a destination URL from a job or follow a redirect with the bearer token.
const regions = new Set(["us", "eu", "in", "ca", "au"]);
const apiOrigin = (token: string) => {
  const region = token.split(".")[1];
  if (!region) {
    return "https://api.svix.com";
  }
  if (!regions.has(region)) {
    throw new Error("Unsupported webhook region");
  }
  return `https://api.${region}.svix.com`;
};

export const workspaceWebhookUrl = (token: string, workspaceId: string) =>
  `${apiOrigin(token)}/api/v1/app/${encodeURIComponent(workspaceId)}`;

export const deliverPostCompletion = Effect.fn("deliverPostCompletion")(
  function* (jobId: string, workspaceId: string, completion: PostCompletion) {
    const config = yield* WorkspaceWebhookConfig;
    if (!config.workspaceIds.has(workspaceId)) {
      return;
    }
    if (!config.token) {
      throw new Error("Workspace webhook credentials unavailable");
    }
    const sql = yield* SqlClient.SqlClient;
    const active = yield* sql<{ id: string }>`SELECT p.id FROM posts p
    JOIN workspaces w ON w.id = p.workspace_id
    JOIN post_revisions r ON r.post_id = p.id AND r.id = ${completion.revisionId}
    WHERE w.id = ${workspaceId} AND p.id = ${completion.postId}
      AND w.deleted_at IS NULL AND p.deleted_at IS NULL AND CURRENT_TIMESTAMP IS NOT NULL`;
    if (!active[0]) {
      return;
    }
    const eventType = "post.completed";
    const eventId = `evt_${jobId}`;
    const payload = {
      id: eventId,
      type: eventType,
      version: 1,
      workspaceId,
      occurredAt: completion.occurredAt,
      data: {
        postId: completion.postId,
        revisionId: completion.revisionId,
        status: completion.status,
        published: completion.published,
        failed: completion.failed,
      },
    };

    yield* handoff(workspaceId, config.token, payload);
  }
);

export const deliverAnalyticsCompletion = Effect.fn(
  "deliverAnalyticsCompletion"
)(function* (
  jobId: string,
  workspaceId: string,
  completion: AnalyticsCompletion
) {
  const config = yield* WorkspaceWebhookConfig;
  if (!config.analyticsWorkspaceIds?.has(workspaceId)) {
    return;
  }
  const sql = yield* SqlClient.SqlClient;
  const active = yield* sql`SELECT c.id FROM connections c
      JOIN workspaces w ON w.id=c.workspace_id
      WHERE w.id=${workspaceId} AND w.deleted_at IS NULL AND c.id=${completion.connectionId}
      AND c.xmin::text=${completion.revision} AND c.disconnected_at IS NULL
      AND (c.expires_at IS NULL OR c.expires_at>now())`;
  if (!active.length) {
    return;
  }
  if (!config.token) {
    throw new Error("Workspace webhook credentials unavailable");
  }
  const { connectionId, windowDays, since, until, occurredAt } = completion;
  yield* handoff(workspaceId, config.token, {
    id: `evt_${jobId}`,
    type: "analytics.completed",
    version: 1,
    workspaceId,
    occurredAt,
    data: { connectionId, windowDays, since, until },
  });
});

const handoff = Effect.fn("workspaceWebhookHandoff")(function* (
  workspaceId: string,
  secret: Redacted.Redacted<string>,
  payload: {
    id: string;
    type: string;
    version: number;
    workspaceId: string;
    occurredAt: string;
    data: Record<string, unknown>;
  }
) {
  const { id: eventId, type: eventType } = payload;
  const token = Redacted.value(secret);
  const url = `${workspaceWebhookUrl(token, workspaceId)}/msg`;
  yield* Effect.tryPromise({
    try: async (signal) => {
      const init = {
        redirect: "manual" as const,
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        headers: { authorization: `Bearer ${token}` },
      };
      let response = await fetch(url, {
        ...init,
        method: "POST",
        headers: {
          ...init.headers,
          "content-type": "application/json",
          "idempotency-key": eventId,
        },
        body: JSON.stringify({ eventId, eventType, payload }),
      });
      // A conflict alone cannot prove the earlier request was accepted.
      const conflict = response.status === 409;
      if (conflict) {
        await response.body?.cancel();
        response = await fetch(
          `${url}/${encodeURIComponent(eventId)}?with_content=true`,
          init
        );
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Webhook handoff rejected");
      }
      const receipt = (await response.json()) as {
        payload?: unknown;
        eventId?: string;
        eventType?: string;
        id?: string;
      };
      if (
        typeof receipt.id !== "string" ||
        !receipt.id ||
        (conflict && !Equal.equals(receipt.payload, payload)) ||
        receipt.eventId !== eventId ||
        receipt.eventType !== eventType
      ) {
        throw new Error("Unconfirmed webhook handoff");
      }
    },
    catch: () => new Error("Workspace webhook delivery was not confirmed"),
  });
});
