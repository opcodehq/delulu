// biome-ignore-all lint/suspicious/noExplicitAny: loosely typed JSON from other processes
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import {
  elsewhere,
  type Person,
  people,
  sideProject,
  studio,
} from "./fake-session.ts";

const readBody = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString();
  return text ? JSON.parse(text) : null;
};

const workspaceId = studio;
const memberships = {
  maya: [
    { workspaceId: studio, name: "Studio", role: "owner" },
    { workspaceId: sideProject, name: "Side project", role: "editor" },
  ],
  theo: [{ workspaceId: studio, name: "Studio", role: "editor" }],
  vera: [{ workspaceId: studio, name: "Studio", role: "viewer" }],
  noor: [{ workspaceId: elsewhere, name: "Elsewhere", role: "owner" }],
} satisfies Record<Person, object[]>;

const readPerson = (authorization = ""): Person | null => {
  const [, payload = "", signature] = authorization.split(".");
  return signature === "signed"
    ? (JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/")))
        .sub as Person)
    : null;
};

const connections = [
  { id: "connection_ig000000", platform: "INSTAGRAM", username: "delulu" },
  { id: "connection_tt000000", platform: "TIKTOK", username: "delulu.tt" },
].map((item) => ({
  authorizationId: null,
  profileId: `profile_${item.username}`,
  displayName: null,
  profileImage: null,
  expiresAt: null,
  ...item,
}));

const signal = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/**
 * Stands in for the Delulu API with its deduplication and review rules. It
 * validates nothing else, so it is not proof that Delulu accepts a request.
 */
export const startDelulu = async (port = 0) => {
  const posts = new Map<string, any>();
  const state = {
    posts,
    creates: [] as any[],
    /** Everything asked by someone signed in, to see what is remembered. */
    requests: 0,
    /** Drop the reply after saving, as a lost connection would. */
    loseNextReply: false,
    /** Drop the request before saving it. */
    dropNext: false,
    refuseNext: null as null | { status: number; error: unknown },
    reviewRequired: false,
  };
  let held: {
    kind: "read" | "refusal";
    arrive: () => void;
    released: Promise<void>;
  } | null = null;
  /**
   * Makes one answer late: the next read of a post, with what it saw at first,
   * or the next create, which is then refused.
   */
  const holdNext = (kind: "read" | "refusal") => {
    const reached = signal();
    const released = signal();
    held = { kind, arrive: reached.resolve, released: released.promise };
    return { reached: reached.promise, now: released.resolve };
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://delulu.test");
    const send = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const body = await readBody(request);
    // Lets browser tests steer and inspect this stand-in from another process.
    if (url.pathname === "/__test") {
      const { publish, ...change } = body ?? {};
      Object.assign(state, change);
      for (const item of posts.values()) {
        if (item.id === publish) {
          item.status = "published";
        }
      }
      return send(200, {
        posts: [...posts.values()],
        creates: state.creates.length,
      });
    }
    const person = readPerson(request.headers.authorization);
    if (!person) {
      return send(401, {
        error: {
          code: "UnauthorizedError",
          message: "Invalid or expired session token",
          details: {},
        },
      });
    }
    state.requests += 1;
    const page = (data: unknown[]) =>
      send(200, { data, total: data.length, limit: 100, offset: 0 });
    const base = `/v1/workspaces/${workspaceId}`;
    if (url.pathname === "/v1/me/workspaces") {
      return page(
        memberships[person].map((item) => ({
          slug: null,
          isPersonal: false,
          ...item,
        }))
      );
    }
    if (url.pathname === "/v1/me") {
      const user = people[person];
      return send(200, {
        user: { ...user, externalId: person, imageUrl: null },
        personalWorkspace: null,
      });
    }
    // As in Delulu, belonging to the workspace in the path is what counts.
    if (!memberships[person].some((item) => item.workspaceId === workspaceId)) {
      return send(403, {
        error: {
          code: "ForbiddenError",
          message: "You are not a member of this workspace",
          details: {},
        },
      });
    }
    if (url.pathname === `${base}/connections`) {
      return page(connections);
    }
    if (url.pathname === `${base}/media`) {
      return page([]);
    }
    if (url.pathname === `${base}/posts` && request.method === "GET") {
      const from = Number(url.searchParams.get("offset") ?? 0);
      const newest = [...posts.values()].reverse();
      return send(200, {
        data: newest.slice(from, from + 100),
        total: newest.length,
        limit: 100,
        offset: from,
      });
    }
    if (url.pathname === `${base}/posts` && request.method === "POST") {
      state.creates.push(body);
      if (held?.kind === "refusal") {
        const { arrive, released } = held;
        held = null;
        arrive();
        await released;
        return send(403, {
          error: { code: "ForbiddenError", message: "Late no", details: {} },
        });
      }
      if (state.dropNext) {
        state.dropNext = false;
        return request.socket.destroy();
      }
      if (state.refuseNext) {
        const { status, error } = state.refuseNext;
        state.refuseNext = null;
        return send(status, { error });
      }
      const key = body.externalSubmissionId;
      if (!posts.has(key)) {
        const now = new Date().toISOString();
        const status = {
          draft: "draft",
          schedule: "scheduled",
          publish_now: "publishing",
        }[body.intent as "draft" | "schedule" | "publish_now"];
        posts.set(key, {
          id: `post_${posts.size + 1}000000000`,
          workspaceId,
          status:
            state.reviewRequired && body.intent !== "draft"
              ? "pending_review"
              : status,
          groups: body.groups,
          targets: body.targets.map((target: any, index: number) => ({
            ...target,
            id: `post_target_${index}00000`,
            revisionId: null,
            status: "pending",
            platformPostId: null,
            platformPostUrl: null,
            postedAt: null,
            error: null,
            attempts: 0,
          })),
          source: "api",
          externalSubmissionId: key,
          createdAt: now,
          updatedAt: now,
        });
      }
      if (state.loseNextReply) {
        state.loseNextReply = false;
        return request.socket.destroy();
      }
      return send(200, posts.get(key));
    }
    const post = [...posts.values()].find(
      (item) => url.pathname === `${base}/posts/${item.id}`
    );
    if (post && held?.kind === "read") {
      const { arrive, released } = held;
      held = null;
      const seen = structuredClone(post);
      arrive();
      await released;
      return send(200, seen);
    }
    return post
      ? send(200, post)
      : send(404, {
          error: {
            code: "NotFoundError",
            message: "Not found",
            details: { resource: "post" },
          },
        });
  });
  await new Promise<void>((resolve) =>
    server.listen(port, "127.0.0.1", () => resolve())
  );
  return {
    state,
    holdNext,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    accountIds: {
      instagram: connections[0]!.id,
      tiktok: connections[1]!.id,
    },
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
};
