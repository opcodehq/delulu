// biome-ignore-all lint/suspicious/noExplicitAny: loosely typed JSON from other processes
import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";
import { WORKSPACE_HEADER } from "../shared/session.ts";
import { app } from "../worker/app.ts";
import type { Env } from "../worker/env.ts";
import {
  CLERK_ISSUER,
  type Person,
  sessionToken,
  studio,
} from "./fake-session.ts";

const migrations = [
  "0001_initial",
  "0002_workspaces",
  "0003_delivery_safety",
  "0004_delivery_attempts",
].map((name) =>
  readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), "utf8")
);
const tables = ["deliveries", "content", "docs", "activity", "agent_tokens"];

const ORIGIN = "https://pipeline.test";

/** Real D1 (SQLite in workerd) behind the real routes. */
export const startApp = async (deluluUrl = "http://127.0.0.1:1") => {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch: () => new Response() }",
    compatibilityDate: "2026-07-01",
    d1Databases: ["DB"],
  });
  const db = (await miniflare.getD1Database("DB")) as unknown as D1Database;
  for (const migration of migrations) {
    await db.batch(
      migration
        .replace(/--.*$/gm, "")
        .split(";")
        .filter((statement) => statement.trim())
        .map((statement) => db.prepare(statement))
    );
  }
  const env: Env = {
    DB: db,
    DELULU_API_URL: deluluUrl,
    DELULU_APP_URL: "https://app.delulu.test",
    CLERK_ISSUER,
    PIPELINE_WORKSPACES: "*",
  };
  let token: string | null = null;
  let workspaceId = studio;

  const request = (path: string, init: RequestInit = {}, using: Env = env) =>
    app.request(
      ORIGIN + path,
      {
        ...init,
        headers: {
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          [WORKSPACE_HEADER]: workspaceId,
          ...init.headers,
        },
      },
      using
    );
  const signIn = (person: Person = "maya", workspace = studio) => {
    token = sessionToken(person);
    workspaceId = workspace;
  };
  /** Sends JSON as whoever is signed in and returns the parsed body with its status. */
  const call = async <T = any>(
    method: string,
    path: string,
    body?: unknown
  ) => {
    const response = await request(path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: (text ? JSON.parse(text) : null) as T,
    };
  };
  let rpcId = 0;
  const rpc = async (
    agentToken: string,
    method: string,
    params: unknown = {}
  ) => {
    rpcId += 1;
    const response = await app.request(
      `${ORIGIN}/mcp`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${agentToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params }),
      },
      env
    );
    return { status: response.status, body: (await response.json()) as any };
  };
  const tool = async (agentToken: string, name: string, args: unknown = {}) => {
    const { body } = await rpc(agentToken, "tools/call", {
      name,
      arguments: args,
    });
    const text: string = body.result.content[0].text;
    return body.result.isError
      ? { error: text }
      : { value: JSON.parse(text) as any };
  };

  return {
    db,
    env,
    request,
    signIn,
    signOut: () => {
      token = null;
    },
    call,
    rpc,
    tool,
    reset: () =>
      db.batch(tables.map((table) => db.prepare(`DELETE FROM ${table}`))),
    stop: () => miniflare.dispose(),
  };
};
export type TestApp = Awaited<ReturnType<typeof startApp>>;
