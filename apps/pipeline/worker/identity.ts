import { can, roleScopeCeiling } from "@delulu/core/domain/auth";
import type { Session } from "../shared/session.ts";
import { clientFor, reading, run } from "./delulu-client.ts";
import { type Env, isOpenTo } from "./env.ts";
import { PipelineError } from "./errors.ts";

const BEARER = /^Bearer (\S+)$/i;
/** How long a removed member can keep going at most. */
const TRUST = 60_000;
const MAX_CACHED = 500;

export interface Member extends Session {
  /** Delulu acts for this person with it. It lives about a minute. */
  readonly token: string;
}

// Only finished results: a Worker may not wait on another request's fetch.
const known = new Map<string, { member: Member; until: number }>();

export const unauthorized = () =>
  new PipelineError(401, "unauthorized", "Sign in to continue");

export const readBearer = (header: string | undefined) =>
  header?.match(BEARER)?.[1] ?? null;

/**
 * Reads claims without trusting them. Delulu also accepts API keys and app
 * grants. Those were not given to Pipeline, so only a Clerk session goes on to
 * Delulu, which checks its signature.
 */
const readSession = (env: Env, token: string) => {
  try {
    const [, payload = ""] = token.split(".");
    const claims = JSON.parse(
      atob(payload.replaceAll("-", "+").replaceAll("_", "/"))
    ) as { iss?: unknown; exp?: unknown };
    return claims.iss === env.CLERK_ISSUER && typeof claims.exp === "number"
      ? { expires: claims.exp * 1000 }
      : null;
  } catch {
    return null;
  }
};

/** Delulu decides who this is and what they belong to. */
export const authenticateMember = async (
  env: Env,
  token: string | null
): Promise<Member> => {
  const session = token ? readSession(env, token) : null;
  const now = Date.now();
  if (!(token && session && session.expires > now)) {
    throw unauthorized();
  }
  const cached = known.get(token);
  if (cached && cached.until > now) {
    return cached.member;
  }
  const client = clientFor(env, token);
  const [me, memberships] = await reading(
    Promise.all([run(client.me.current()), run(client.me.workspaces())])
  );
  const workspaces = memberships.data.map((item) => ({
    id: item.workspaceId,
    name: item.name,
    open:
      isOpenTo(env, item.workspaceId) &&
      can(roleScopeCeiling[item.role], "posts:write"),
    managesAgents: can(roleScopeCeiling[item.role], "apikeys:write"),
  }));
  const member: Member = {
    token,
    user: {
      id: me.user.id,
      name: me.user.name ?? me.user.email ?? "Someone",
      email: me.user.email,
    },
    workspaces,
  };
  if (known.size >= MAX_CACHED) {
    known.clear();
  }
  known.set(token, { member, until: Math.min(session.expires, now + TRUST) });
  return member;
};
