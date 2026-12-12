import type { DeluluApiClient } from "./api-client.js";

export type ToolScope =
  | "accounts:read"
  | "accounts:write"
  | "posts:read"
  | "posts:write"
  | "media:write"
  | "stats:read"
  | null;
export type ClientSource =
  | DeluluApiClient
  | ((extra: unknown, scope: ToolScope) => DeluluApiClient);

export function resolveClient(
  client: ClientSource,
  extra: unknown,
  scope: ToolScope
) {
  return typeof client === "function" ? client(extra, scope) : client;
}
