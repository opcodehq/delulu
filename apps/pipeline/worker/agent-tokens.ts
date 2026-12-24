import type { AgentToken } from "../shared/content.ts";
import { randomToken, sha256 } from "./crypto.ts";
import { notFound } from "./errors.ts";
import type { Space } from "./space.ts";

const TOKEN_PREFIX = "dpl_";

interface TokenRow {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
}
const toToken = (row: TokenRow): AgentToken => ({
  id: row.id,
  name: row.name,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
});

export const listTokens = async ({ db, workspaceId }: Space) => {
  const { results } = await db
    .prepare(
      `SELECT id, name, created_at, last_used_at FROM agent_tokens
       WHERE workspace_id = ? ORDER BY created_at DESC, id`
    )
    .bind(workspaceId)
    .all<TokenRow>();
  return results.map(toToken);
};

/** Only the hash is stored, so the token can be shown exactly once. */
export const createToken = async ({ db, workspaceId }: Space, name: string) => {
  const token = TOKEN_PREFIX + randomToken();
  const row: TokenRow = {
    id: crypto.randomUUID(),
    name,
    created_at: Date.now(),
    last_used_at: null,
  };
  await db
    .prepare(
      "INSERT INTO agent_tokens (id, workspace_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)"
    )
    .bind(row.id, workspaceId, row.name, await sha256(token), row.created_at)
    .run();
  return { ...toToken(row), token };
};

export const revokeToken = async ({ db, workspaceId }: Space, id: string) => {
  const result = await db
    .prepare("DELETE FROM agent_tokens WHERE id = ? AND workspace_id = ?")
    .bind(id, workspaceId)
    .run();
  if (!result.meta.changes) {
    throw notFound("That token");
  }
};

/** Returns the agent and its workspace for a live token. */
export const authenticateAgent = async (
  db: D1Database,
  token: string | null
) => {
  if (!token?.startsWith(TOKEN_PREFIX)) {
    return null;
  }
  return db
    .prepare(
      "UPDATE agent_tokens SET last_used_at = ? WHERE token_hash = ? RETURNING name, workspace_id AS workspaceId"
    )
    .bind(Date.now(), await sha256(token))
    .first<{ name: string; workspaceId: string }>();
};
