import type { DeluluApiClient } from "./api-client.js";

export type ToolScope =
  | "accounts:read"
  | "accounts:write"
  | "reviews:read"
  | "posts:read"
  | "posts:write"
  | "media:write"
  | "stats:read"
  | "webhooks:read"
  | "webhooks:write"
  | null;
interface ToolContext {
  readonly signal: AbortSignal;
}
export type ClientSource =
  | DeluluApiClient
  | ((extra: ToolContext, scope: ToolScope) => DeluluApiClient);

export function resolveClient(
  client: ClientSource,
  extra: ToolContext,
  scope: ToolScope
) {
  return typeof client === "function" ? client(extra, scope) : client;
}
