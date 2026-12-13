import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import {
  Connection,
  ConnectionId,
  MemberId,
  makeConnectionRepository,
  makeId,
  PostGroupId,
  PostId,
  WorkspaceId,
} from "@delulu/core";
import {
  AgencyService,
  ClerkTokenVerifier,
  IdentityService,
  MembershipService,
  PostService,
  RateLimiterService,
  ShareLinkService,
} from "@delulu/services";
import { Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildWebHandler } from "../src/app";
import { makeBaseLayer } from "../src/base-layer";
import type { Env } from "../src/env";

const env = {
  DATABASE_URL:
    process.env.DATABASE_URL ??
    "postgres://delulu:delulu@localhost:5432/delulu",
  ENCRYPTION_SECRET: "integration-encryption-secret",
  APP_BASE_URL: "http://localhost:3000",
  // Throwaway key: the OAuth issuer is wired into every request's layer.
  AS_SIGNING_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString(),
} as unknown as Env;
const sessions = new Set<string>();
let limiterTime = 59_999;
const base = makeBaseLayer(env, {
  clerk: Layer.succeed(
    ClerkTokenVerifier,
    ClerkTokenVerifier.of({
      verify: (token) =>
        sessions.has(token)
          ? Effect.succeed({ sub: token })
          : Effect.fail(new UnauthorizedError({ message: "Invalid session" })),
    })
  ),
  rateLimiter: RateLimiterService.inMemoryLayer({
    sessionPerMinute: 100,
    nowMillis: () => limiterTime,
  }),
});
const { handler, dispose } = buildWebHandler(base);
const call = (path: string, init?: RequestInit) =>
  (handler as unknown as (request: Request) => Promise<Response>)(
    new Request(`http://api.test${path}`, init)
  );

let token = "";
let workspaceId = "";
let postId = "";

beforeAll(async () => {
  const seeded = await Effect.runPromise(
    Effect.gen(function* () {
      const identity = yield* IdentityService;
      const memberships = yield* MembershipService;
      const posts = yield* PostService;
      const shares = yield* ShareLinkService;
      const resolved = yield* identity.resolve({
        sub: `clerk_${crypto.randomUUID()}`,
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO subscriptions(id,billing_owner_user_id,plan,status,current_period_start,current_period_end)
        VALUES(${crypto.randomUUID()},${resolved.user.id},'VIBE','active',now(),now()+interval '1 month')`;
      const workspace = resolved.personalWorkspace?.id as WorkspaceId;
      const member = Option.getOrThrow(
        yield* memberships.resolve({
          workspaceId: workspace,
          userId: resolved.user.id,
        })
      );
      const connection = yield* (yield* makeConnectionRepository()).insert(
        Connection.insert.make({
          id: makeId(ConnectionId),
          legacyConvexId: null,
          workspaceId: workspace,
          platform: "TWITTER",
          profileId: crypto.randomUUID(),
          username: "studio",
          displayName: "Studio",
          accessToken: "opaque",
          refreshToken: null,
          cipherVersion: "v1",
          expiresAt: null,
          metadata: {},
        })
      );
      const groupId = makeId(PostGroupId);
      const post = yield* posts.create({
        workspaceId: workspace,
        actor: { memberId: member.memberId, role: member.role },
        value: {
          groups: [
            {
              id: groupId,
              isDefault: true,
              segments: [{ text: "Launch thread", media: [] }],
            },
          ],
          targets: [
            {
              connectionId: connection.id,
              groupId,
              settings: {
                platform: "TWITTER",
                values: { replyRestriction: "everyone" },
              },
              scheduledAt: null,
            },
          ],
          intent: "draft",
        },
      });
      const link = yield* shares.create({
        workspaceId: workspace,
        postId: post.id,
        memberId: member.memberId,
        access: "anyone",
      });
      return { token: link.token, workspaceId: workspace, postId: post.id };
    }).pipe(Effect.provide(base))
  );
  ({ token, workspaceId, postId } = seeded);
});

afterAll(() => dispose());

describe("share link HTTP routes", () => {
  it("serves anyone-links without credentials", async () => {
    const response = await call(`/v1/public/shares/${token}`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.brand).toBeNull();
    expect(body.channels[0]).toMatchObject({
      platform: "TWITTER",
      displayName: "Studio",
      segments: [{ text: "Launch thread", media: [] }],
    });
  });

  it("redacts link tokens in request logs even on failed access", async () => {
    const log = vi.spyOn(console, "log").mockReturnValue(undefined);
    try {
      for (const prefix of ["/v1/public/shares", "/v1/shares"]) {
        const path = prefix + "/private-preview-token";
        await call(path);
        await call(path + "/comments", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ body: "Check", authorName: "Guest" }),
        });
      }
      const output = JSON.stringify(log.mock.calls);
      expect(output).not.toContain("private-preview-token");
      for (const prefix of ["/v1/public/shares", "/v1/shares"]) {
        expect(output).toContain(prefix + "/REDACTED/comments");
        expect(output).toContain(prefix + '/REDACTED"');
      }
    } finally {
      log.mockRestore();
    }
  });

  it("uses only the published brand of the link owner and honors revocation", async () => {
    const create = (name: string) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const sub = crypto.randomUUID();
          sessions.add(sub);
          const { user } = yield* (yield* IdentityService).resolve({ sub });
          const auth = {
            userId: user.id,
            credential: "session",
            scopes: "full",
          } as const;
          const agencies = yield* AgencyService;
          const agency = yield* agencies.create(auth, { name });
          const brand = yield* agencies.patchBrand(auth, agency.id, {
            expectedRevision: 1,
            displayName: name,
            accentColor: "#123456",
            published: true,
            supportUrl: "https://support.example.test",
          });
          const workspace = makeId(WorkspaceId);
          const memberId = makeId(MemberId);
          const post = makeId(PostId);
          yield* sql`INSERT INTO workspaces (id,name,is_personal,billing_owner_user_id,billing_account_id,agency_id)
        SELECT ${workspace},'Customer',false,NULL,id,${agency.id} FROM billing_accounts WHERE agency_id=${agency.id}`;
          yield* sql`INSERT INTO agency_customer_access (id,agency_id,user_id,role,scope,created_by_user_id)
        VALUES (${crypto.randomUUID()},${agency.id},${user.id},'approver','all',${user.id})`;
          yield* sql`INSERT INTO workspace_members (id,workspace_id,user_id,role,agency_managed)
        VALUES (${memberId},${workspace},${user.id},'approver',true)`;
          yield* sql`INSERT INTO posts (id,workspace_id,status,content,created_by_member_id,source)
        VALUES (${post},${workspace},'draft','{"groups":[{"id":"group","isDefault":true,"segments":[{"text":"Preview","media":[]}]}]}'::jsonb,${memberId},'app')`;
          const share = yield* (yield* ShareLinkService).create({
            workspaceId: workspace,
            postId: post,
            memberId,
            access: "anyone",
          });
          return {
            workspace,
            agencyId: agency.id,
            brand,
            session: { headers: { authorization: `Bearer ${sub}` } },
            memberPath: "/v1/shares/" + share.token,
            path: "/v1/public/shares/" + share.token,
          };
        }).pipe(Effect.provide(base))
      );
    const [north, south] = await Promise.all([
      create("North Studio"),
      create("South Studio"),
    ]);
    const view = async (path: string) => {
      const response = await call(path);
      expect(response.status).toBe(200);
      return response.json();
    };
    const [first, second] = await Promise.all([
      view(north.path + "?brand=" + south.brand.publicSlug),
      view(south.path),
    ]);
    expect(first.brand).toEqual({
      id: north.brand.id,
      publicSlug: north.brand.publicSlug,
      displayName: "North Studio",
      revision: 2,
      accentColor: "#123456",
      supportUrl: "https://support.example.test",
      privacyUrl: null,
      termsUrl: null,
      logoUrl: null,
      darkLogoUrl: null,
    });
    expect(second.brand.displayName).toBe("South Studio");
    expect(JSON.stringify(first)).not.toContain(north.agencyId);
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE post_share_links SET access='workspace' WHERE workspace_id=${south.workspace}`;
      }).pipe(Effect.provide(base))
    );
    const member = await call(south.memberPath, south.session);
    expect(member.status).toBe(200);
    expect(member.headers.get("cache-control")).toBe("no-store");
    expect((await member.json()).brand).toEqual(second.brand);
    const denied = await call(south.memberPath, north.session);
    expect(denied.status).toBe(403);
    expect(await denied.text()).not.toContain(south.brand.id);
    expect((await call(south.path)).status).toBe(401);
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE brands SET published=false WHERE agency_id=${north.agencyId}`;
        yield* sql`UPDATE workspaces SET deleted_at=now() WHERE id=${south.workspace}`;
      }).pipe(Effect.provide(base))
    );
    expect((await view(north.path)).brand).toBeNull();
    expect((await call(south.path)).status).toBe(404);
  });

  it("accepts a guest comment and validates its fields", async () => {
    const post = (payload: unknown) =>
      call(`/v1/public/shares/${token}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    const ok = await post({ authorName: "Priya", body: "Looks great" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ authorName: "Priya" });
    const authorName = "😀".repeat(60);
    const body = "😀".repeat(2000);
    const boundary = await post({ authorName, body });
    expect(boundary.status).toBe(200);
    expect(await boundary.json()).toMatchObject({ authorName, body });
    expect((await post({ authorName: authorName + "a", body })).status).toBe(
      400
    );
    expect((await post({ authorName, body: body + "a" })).status).toBe(400);
    expect((await post({ authorName: "", body: "x" })).status).toBe(400);
    expect(
      (await post({ authorName: "Priya", body: "a".repeat(2001) })).status
    ).toBe(400);
  });

  it("limits each guest separately so one person can't block reviewers", async () => {
    const comment = (ip: string) =>
      call(`/v1/public/shares/${token}/comments`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": ip,
        },
        body: JSON.stringify({ authorName: "Guest", body: "Note" }),
      });
    for (let index = 0; index < 20; index++) {
      expect((await comment("203.0.113.7")).status).toBe(200);
    }
    const blocked = await comment("203.0.113.7");
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).error.code).toBe("RateLimitedError");
    expect((await comment("198.51.100.4")).status).toBe(200);
    limiterTime += 1;
    expect((await comment("203.0.113.7")).status).toBe(200);
  });

  it("maps unknown, expired, and members-only links to clear statuses", async () => {
    expect((await call("/v1/public/shares/unknown-token")).status).toBe(404);

    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE post_share_links SET access = 'workspace'
          WHERE post_id = ${postId} AND revoked_at IS NULL`;
      }).pipe(Effect.provide(base))
    );
    const membersOnly = await call(`/v1/public/shares/${token}`);
    expect(membersOnly.status).toBe(401);
    expect((await membersOnly.json()).error.code).toBe("UnauthorizedError");

    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE post_share_links SET expires_at = now() - interval '1 minute'
          WHERE post_id = ${postId} AND revoked_at IS NULL`;
      }).pipe(Effect.provide(base))
    );
    const expired = await call(`/v1/public/shares/${token}`);
    expect(expired.status).toBe(410);
    expect((await expired.json()).error.code).toBe("ShareLinkExpiredError");
  });

  it("keeps member management and signed-in viewing behind authentication", async () => {
    expect(
      (await call(`/v1/workspaces/${workspaceId}/posts/${postId}/share`)).status
    ).toBe(401);
    expect((await call(`/v1/shares/${token}`)).status).toBe(401);
  });
});
