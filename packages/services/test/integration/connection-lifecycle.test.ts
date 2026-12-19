import { makeTokenCipher, TokenCipher } from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it, vi } from "vitest";
import {
  AutomationKvNamespace,
  AutomationKvService,
} from "../../src/automation-kv";
import { AutomationSessionService } from "../../src/automation-sessions";
import { AutomationService } from "../../src/automations";
import {
  ConnectionStateConfig,
  ConnectionStateService,
  ConnectionsService,
} from "../../src/connections";
import { IdentityService } from "../../src/identity";
import { JobService } from "../../src/jobs";
import { LifecycleService } from "../../src/lifecycle";
import { communityProductQuota } from "./product-policy";

const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: true,
});

const makeLayer = (cacheMode: "warm" | "cold" | "outage" = "warm") => {
  const cache = new Map<string, string>();
  const Namespace = Layer.succeed(
    AutomationKvNamespace,
    AutomationKvNamespace.of({
      get: async (key) => {
        if (cacheMode === "outage") {
          throw new Error("KV unavailable");
        }
        return cacheMode === "warm" ? (cache.get(key) ?? null) : null;
      },
      put: async (key, value) => {
        cache.set(key, value);
      },
      delete: async (key) => {
        cache.delete(key);
      },
    })
  );
  const Kv = AutomationKvService.layer.pipe(Layer.provide(Namespace));
  const Jobs = Layer.succeed(
    JobService,
    JobService.of({
      enqueue: () => Effect.succeed("test"),
      cancel: () => Effect.void,
    })
  );
  const State = ConnectionStateService.layer.pipe(
    Layer.provide(
      Layer.succeed(
        ConnectionStateConfig,
        ConnectionStateConfig.of({ secret: "lifecycle-test-state" })
      )
    )
  );
  const Connections = ConnectionsService.layer.pipe(
    Layer.provide([
      State,
      communityProductQuota,
      Namespace,
      Layer.succeed(
        TokenCipher,
        TokenCipher.of(makeTokenCipher("lifecycle-test-secret"))
      ),
      Layer.succeed(
        LifecycleService,
        LifecycleService.of({
          record: () => Effect.void,
          recordAccount: () => Effect.void,
          syncWorkspace: () => Effect.void,
          runScheduled: () => Effect.succeed(null),
          runAccountScheduled: () => Effect.succeed(null),
        })
      ),
    ])
  );
  return Layer.mergeAll(
    IdentityService.layer,
    Connections,
    Kv,
    AutomationService.layer.pipe(Layer.provide([Kv, Jobs])),
    AutomationSessionService.layer.pipe(Layer.provide(Kv))
  ).pipe(Layer.provideMerge(Pg));
};

const seed = Effect.gen(function* () {
  const identity = yield* IdentityService;
  const connections = yield* ConnectionsService;
  const owner = yield* identity.resolve({ sub: crypto.randomUUID() });
  const workspaceId = owner.personalWorkspace!.id;
  const profileId = crypto.randomUUID();
  const credentials = {
    socialType: "INSTAGRAM" as const,
    profileId,
    accessToken: "provider-token",
  };
  yield* connections.upsertFromOAuth(workspaceId, credentials);
  const connectionId = (yield* connections.list(workspaceId, 10, 0)).data[0]!
    .id;
  return { workspaceId, profileId, connectionId, credentials };
});

const seedAutomation = Effect.gen(function* () {
  const account = yield* seed;
  const automations = yield* AutomationService;
  const sessions = yield* AutomationSessionService;
  const created = [];
  for (const targetMode of ["specific", "all"] as const) {
    created.push(
      yield* automations.create(account.workspaceId, {
        connectionId: account.connectionId,
        platform: "instagram",
        category: "comment",
        name: "Disconnect lifecycle",
        triggers: [
          {
            id: "trigger",
            type: "trigger",
            triggerType: "comment",
            targetMode,
            targetPostIds: targetMode === "specific" ? ["media"] : [],
          },
        ],
        steps: [],
      })
    );
  }
  const session = yield* sessions.start({
    workspaceId: account.workspaceId,
    automationId: created[0]!.id,
    profileId: account.profileId,
    platformUserId: "recipient",
    platformUsername: null,
    currentStepId: "step",
    triggerEventId: "event",
    triggerMediaId: "media",
  });
  return { ...account, session };
});

const cacheModes = ["warm", "cold", "outage"] as const;
describe.each(cacheModes)("%s KV", (cacheMode) => {
  it("blocks specific and all-post triggers", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const account = yield* seedAutomation;
        const automations = yield* AutomationService;
        const connections = yield* ConnectionsService;
        expect(
          yield* automations.findForTrigger(account.profileId, "media")
        ).toHaveLength(2);
        yield* connections.remove(account.workspaceId, account.connectionId);
        expect(
          yield* automations.findForTrigger(account.profileId, "media")
        ).toEqual([]);
        yield* connections.upsertFromOAuth(
          account.workspaceId,
          account.credentials
        );
        expect(
          yield* automations.findForTrigger(account.profileId, "media")
        ).toHaveLength(2);
      }).pipe(Effect.provide(makeLayer(cacheMode)))
    );
  });

  it("blocks existing sessions", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const account = yield* seedAutomation;
        const sessions = yield* AutomationSessionService;
        const connections = yield* ConnectionsService;
        expect(
          (yield* sessions.findActive(account.profileId, "recipient"))?.id
        ).toBe(account.session.id);
        yield* connections.remove(account.workspaceId, account.connectionId);
        expect(
          yield* sessions.findActive(account.profileId, "recipient")
        ).toBeNull();
        yield* connections.upsertFromOAuth(
          account.workspaceId,
          account.credentials
        );
        expect(
          (yield* sessions.findActive(account.profileId, "recipient"))?.id
        ).toBe(account.session.id);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE automations SET enabled = false WHERE id = ${account.session.automationId}`;
        expect(
          yield* sessions.findActive(account.profileId, "recipient")
        ).toBeNull();
      }).pipe(Effect.provide(makeLayer(cacheMode)))
    );
  });
});

describe("workspace account pages", () => {
  it("orders ties across pages and counts only active matches even past the end", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const identity = yield* IdentityService;
        const connections = yield* ConnectionsService;
        const sql = yield* SqlClient.SqlClient;
        const owner = yield* identity.resolve({ sub: crypto.randomUUID() });
        const workspace = owner.personalWorkspace!.id;
        const foreign = yield* seed;
        const prefix = crypto.randomUUID();
        const attempt = crypto.randomUUID();
        yield* sql`INSERT INTO connections
          (id, workspace_id, platform, profile_id, access_token, metadata, disconnected_at)
          SELECT ${prefix} || n, CASE WHEN n = 104 THEN ${foreign.workspaceId} ELSE ${workspace} END,
            'INSTAGRAM', ${prefix} || n, 'fixture',
            CASE WHEN n = 103 THEN '{}'::jsonb ELSE jsonb_build_object('authorizationId', ${attempt}::text) END,
            CASE WHEN n = 105 THEN now() END
          FROM generate_series(105, 1, -1) n`;
        const list = (offset: number, authorizationId?: string) =>
          connections.list(workspace, 100, offset, authorizationId);
        const first = yield* list(0, attempt);
        const last = yield* list(100, attempt);
        expect(first.total).toBe(102);
        expect(first.data).toHaveLength(100);
        expect(last.total).toBe(102);
        expect(last.data).toHaveLength(2);
        expect([...first.data, ...last.data].map((item) => item.id)).toEqual(
          Array.from({ length: 102 }, (_, index) => prefix + (index + 1)).sort()
        );
        expect(yield* list(200, attempt)).toMatchObject({
          data: [],
          total: 102,
        });
        expect(yield* list(0, crypto.randomUUID())).toMatchObject({
          data: [],
          total: 0,
        });
        expect(yield* list(100)).toMatchObject({ total: 103 });
      }).pipe(Effect.provide(makeLayer()))
    );
  });
});

describe("connection transfer lifecycle", () => {
  it("rejects stale session keys and old-workspace automations", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const account = yield* seedAutomation;
        const sessions = yield* AutomationSessionService;
        const kv = yield* AutomationKvService;
        const automations = yield* AutomationService;
        const connections = yield* ConnectionsService;
        const identity = yield* IdentityService;
        for (const [profileId, platformUserId] of [
          ["other-profile", "recipient"],
          [account.profileId, "other-recipient"],
        ]) {
          yield* kv.putSession({
            profileId,
            platformUserId,
            automationId: account.session.automationId,
            sessionId: account.session.id,
          });
          expect(
            yield* sessions.findActive(profileId, platformUserId)
          ).toBeNull();
        }
        const destination = yield* identity.resolve({
          sub: crypto.randomUUID(),
        });
        yield* connections.confirmTransfer({
          connectionId: account.connectionId,
          sourceWorkspaceId: account.workspaceId,
          destinationWorkspaceId: destination.personalWorkspace!.id,
        });
        expect(
          yield* sessions.findActive(account.profileId, "recipient")
        ).toBeNull();
        expect(
          yield* automations.findForTrigger(account.profileId, "media")
        ).toEqual([]);
      }).pipe(Effect.provide(makeLayer()))
    );
  });

  const methods = ["oauth", "direct"] as const;
  it.each(methods)("%s rejects cleared tokens", async (method) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const account = yield* seed;
        const identity = yield* IdentityService;
        const connections = yield* ConnectionsService;
        const sql = yield* SqlClient.SqlClient;
        const destination = yield* identity.resolve({
          sub: crypto.randomUUID(),
        });
        const destinationWorkspaceId = destination.personalWorkspace!.id;
        const auth = {
          userId: destination.user.id,
          credential: "session" as const,
          scopes: "full" as const,
        };
        const authorize = () =>
          connections.upsertFromOAuth(
            destinationWorkspaceId,
            account.credentials,
            `u:${destination.user.id}`
          );
        const grant = yield* authorize();
        if (!(grant.status === "transfer_required" && grant.transferToken)) {
          throw new Error("Expected a pending transfer grant");
        }
        yield* connections.remove(account.workspaceId, account.connectionId);
        const rejected = yield* (
          method === "oauth"
            ? connections.confirmOAuthTransfer({
                connectionId: account.connectionId,
                destinationWorkspaceId,
                auth,
                transferToken: grant.transferToken,
              })
            : connections.confirmTransfer({
                connectionId: account.connectionId,
                sourceWorkspaceId: account.workspaceId,
                destinationWorkspaceId,
              })
        ).pipe(Effect.result);
        expect(rejected).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ConflictError" },
        });
        const rows = yield* sql<{
          workspaceId: string;
          accessToken: string;
          disconnectedAt: Date | null;
        }>`
        SELECT workspace_id, access_token, disconnected_at FROM connections WHERE id = ${account.connectionId}`;
        expect(rows[0]).toMatchObject({
          workspaceId: account.workspaceId,
          accessToken: "",
        });
        expect(rows[0]?.disconnectedAt).toBeInstanceOf(Date);
        expect(
          (yield* connections.list(destinationWorkspaceId, 10, 0)).total
        ).toBe(0);
        const missing = yield* connections
          .confirmTransfer({
            connectionId: "missing",
            sourceWorkspaceId: account.workspaceId,
            destinationWorkspaceId,
          })
          .pipe(Effect.result);
        expect(missing).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "NotFoundError" },
        });
        const fresh = yield* authorize();
        if (!(fresh.status === "transfer_required" && fresh.transferToken)) {
          throw new Error("Expected a fresh transfer grant");
        }
        yield* connections.confirmOAuthTransfer({
          connectionId: account.connectionId,
          destinationWorkspaceId,
          auth,
          transferToken: fresh.transferToken,
        });
        expect(
          (yield* connections.list(destinationWorkspaceId, 10, 0)).data[0]?.id
        ).toBe(account.connectionId);
      }).pipe(Effect.provide(makeLayer()))
    );
  });
});

it("encrypts a verified Farcaster credential, reconnects in place and refuses cross-workspace replacement", async () => {
  const signerUuid = crypto.randomUUID();
  const fid = crypto.getRandomValues(new Uint32Array(1))[0]! || 1;
  const credential = { apiKey: "secret-first", signerUuid };
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () =>
      Response.json({ signer_uuid: signerUuid, status: "approved", fid })
    );
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const connections = yield* ConnectionsService;
        const identity = yield* IdentityService;
        const sql = yield* SqlClient.SqlClient;
        const owner = (yield* identity.resolve({ sub: crypto.randomUUID() }))
          .personalWorkspace!.id;
        const other = (yield* identity.resolve({ sub: crypto.randomUUID() }))
          .personalWorkspace!.id;
        expect(yield* connections.connectFarcaster(owner, credential)).toEqual({
          fid: String(fid),
        });
        yield* connections.connectFarcaster(owner, {
          ...credential,
          apiKey: "secret-second",
        });
        const read = sql`SELECT id,access_token FROM connections WHERE platform='FARCASTER' AND profile_id=${String(fid)}`;
        const rows = yield* read;
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).not.toContain("secret");
        expect(JSON.stringify(rows)).not.toContain(signerUuid);
        const result = yield* connections
          .connectFarcaster(other, credential)
          .pipe(Effect.result);
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ConflictError" },
        });
        expect(yield* read).toEqual(rows);
        const visible = yield* connections.list(owner, 10, 0);
        expect(JSON.stringify(visible)).not.toContain(signerUuid);
        expect(JSON.stringify(visible)).not.toContain("secret");
      }).pipe(Effect.provide(makeLayer()))
    );
  } finally {
    request.mockRestore();
  }
});

it.each([
  false,
  true,
])("matches a CLI reconnect and applies Instagram automation consent only after transfer (%s)", async (includeAutomations) => {
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    throw new Error("Unexpected request");
  });
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const account = yield* seed;
        const connections = yield* ConnectionsService;
        const identity = yield* IdentityService;
        const receiver = yield* identity.resolve({ sub: crypto.randomUUID() });
        const destination = receiver.personalWorkspace!.id;
        const auth = {
          userId: receiver.user.id,
          credential: "session" as const,
          scopes: "full" as const,
        };
        const connect = (token: string) =>
          Effect.gen(function* () {
            request
              .mockResolvedValueOnce(Response.json({ access_token: "short" }))
              .mockResolvedValueOnce(
                Response.json({ access_token: token, expires_in: 600 })
              )
              .mockResolvedValueOnce(
                Response.json({
                  user_id: account.profileId,
                  username: "account",
                })
              );
            if (token === "reconnected-token" && includeAutomations) {
              request.mockResolvedValueOnce(Response.json({ success: true }));
            }
            const grant = yield* connections.mint(
              destination,
              "INSTAGRAM",
              auth,
              true,
              "cli",
              undefined,
              includeAutomations
            );
            const state = new URL(grant.url).searchParams.get("state")!;
            const { response: callback } = yield* connections.handleCallback({
              platform: "instagram",
              state,
              code: "fixture",
              error: null,
              errorReason: null,
            });
            return { grant, callback };
          });
        const first = yield* connect("destination-token");
        const transferToken = new URL(
          first.callback.headers.get("location")!,
          "https://app.example"
        ).searchParams.get("transferToken");
        expect(transferToken).toBeTruthy();
        expect(request).toHaveBeenCalledTimes(3);
        expect((yield* connections.list(destination, 10, 0)).total).toBe(0);
        if (includeAutomations) {
          request.mockResolvedValueOnce(Response.json({ success: true }));
        }
        const confirm = () =>
          connections.confirmOAuthTransfer({
            connectionId: account.connectionId,
            destinationWorkspaceId: destination,
            auth,
            transferToken: transferToken!,
          });
        yield* confirm();
        yield* confirm();
        expect(request).toHaveBeenCalledTimes(includeAutomations ? 4 : 3);
        if (includeAutomations) {
          expect(String(request.mock.calls[3]![0])).toContain(
            "/subscribed_apps"
          );
          expect(String(request.mock.calls[3]![0])).toContain(
            "destination-token"
          );
        }
        const current = () =>
          connections
            .list(destination, 10, 0)
            .pipe(Effect.map((page) => page.data[0]!));
        expect(first.grant.authorizationId).toBeTruthy();
        expect((yield* current()).authorizationId).toBe(
          first.grant.authorizationId
        );
        request.mockClear();
        const second = yield* connect("reconnected-token");
        expect(
          (yield* connections.list(
            destination,
            1,
            0,
            first.grant.authorizationId
          )).total
        ).toBe(0);
        expect(
          (yield* connections.list(
            destination,
            1,
            0,
            second.grant.authorizationId
          )).data[0]?.id
        ).toBe(account.connectionId);
        expect(second.grant.authorizationId).not.toBe(
          first.grant.authorizationId
        );
        expect(yield* current()).toMatchObject({
          id: account.connectionId,
          authorizationId: second.grant.authorizationId,
        });
        expect(request).toHaveBeenCalledTimes(includeAutomations ? 4 : 3);
      }).pipe(Effect.provide(makeLayer()))
    );
  } finally {
    request.mockRestore();
  }
});

it("binds encrypted Facebook Page choices to the verified attempt and connects only the selected identity", async () => {
  const pageId = String(Date.now());
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => {
      throw new Error("unexpected request");
    })
    .mockResolvedValueOnce(Response.json({ access_token: "short" }))
    .mockResolvedValueOnce(Response.json({ access_token: "long-token" }))
    .mockResolvedValueOnce(
      Response.json({
        data: [
          {
            id: "54321",
            name: "Reports only",
            tasks: ["ANALYZE"],
            access_token: "other",
          },
        ],
        paging: {
          next: "https://other.example/",
          cursors: { after: "next-cursor" },
        },
      })
    )
    .mockResolvedValueOnce(
      Response.json({
        data: [
          {
            id: pageId,
            name: "Test Store",
            tasks: ["CREATE_CONTENT", "ANALYZE"],
            access_token: "page-secret",
          },
        ],
      })
    );
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const user = yield* (yield* IdentityService).resolve({
          sub: crypto.randomUUID(),
        });
        const workspaceId = user.personalWorkspace!.id;
        const connections = yield* ConnectionsService;
        const mint = (insights: boolean) =>
          connections.mint(
            workspaceId,
            "FACEBOOK",
            { userId: user.user.id, credential: "session", scopes: "full" },
            insights,
            "cli"
          );
        const grant = yield* mint(true);
        const first = new URL(grant.url);
        const other = yield* mint(false);
        const second = new URL(other.url);
        expect(first.searchParams.get("scope")?.split(",")).toEqual(
          expect.arrayContaining(["pages_read_engagement", "read_insights"])
        );
        expect(second.searchParams.get("scope")).not.toContain("read_insights");
        const state = first.searchParams.get("state")!;
        const { response } = yield* connections.handleCallback({
          platform: "facebook",
          state,
          code: "private-code",
          error: null,
          errorReason: null,
        });
        const redirect = new URL(response.headers.get("location")!);
        expect(redirect.pathname).toBe("/facebook-page-select");
        expect(redirect.href).not.toContain("private-code");
        expect(
          request.mock.calls.every(
            ([url, init]) =>
              new URL(String(url)).origin === "https://graph.facebook.com" &&
              init?.redirect === "manual"
          )
        ).toBe(true);
        expect(String(request.mock.calls[3]?.[0])).toContain(
          "after=next-cursor"
        );
        expect(String(request.mock.calls[3]?.[0])).not.toContain("long-token");
        const selectionId = redirect.searchParams.get("selection")!;
        const input = { selectionId, state };
        const { targets: choices } =
          yield* connections.listFacebookPages(input);
        expect(choices).toEqual([
          {
            id: "54321",
            name: "Reports only",
            canPublish: false,
            canAnalyze: true,
          },
          {
            id: pageId,
            name: "Test Store",
            canPublish: true,
            canAnalyze: true,
          },
        ]);
        const complete = (targetId: string, signed = state) =>
          connections.completeFacebookPage({
            state: signed,
            selectionId,
            targetId,
          });
        expect(
          yield* Effect.result(
            complete(pageId, second.searchParams.get("state")!)
          )
        ).toMatchObject({ _tag: "Failure" });
        expect(yield* Effect.result(complete("54321"))).toMatchObject({
          _tag: "Failure",
        });
        expect(yield* complete(pageId)).toMatchObject({
          profileId: pageId,
          name: "Test Store",
          client: "cli",
          status: "created",
        });
        expect(yield* Effect.result(complete(pageId))).toMatchObject({
          _tag: "Failure",
        });
        expect(
          (yield* connections.list(workspaceId, 10, 0)).data
        ).toMatchObject([{ platform: "FACEBOOK", profileId: pageId }]);
        expect(grant.authorizationId).toBeTruthy();
        expect(
          (yield* connections.list(workspaceId, 10, 0, grant.authorizationId))
            .data
        ).toMatchObject([{ authorizationId: grant.authorizationId }]);
        expect(
          (yield* connections.list(workspaceId, 10, 0, other.authorizationId))
            .data
        ).toEqual([]);
      }).pipe(Effect.provide(makeLayer()))
    );
  } finally {
    request.mockRestore();
  }
});

it("correlates reconnects for a single-step Threads account with the exact CLI attempt", async () => {
  const profile = String(Date.now());
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.origin !== "https://graph.threads.net") {
        throw new Error("Unexpected origin");
      }
      return url.pathname.endsWith("/me")
        ? Response.json({ id: profile, username: "creator" })
        : Response.json({ access_token: "fixture", expires_in: 3600 });
    });
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const user = yield* (yield* IdentityService).resolve({
          sub: crypto.randomUUID(),
        });
        const workspaceId = user.personalWorkspace!.id;
        const connections = yield* ConnectionsService;
        const connect = () =>
          Effect.gen(function* () {
            const grant = yield* connections.mint(
              workspaceId,
              "THREADS",
              { userId: user.user.id, credential: "session", scopes: "full" },
              true,
              "cli"
            );
            const state = new URL(grant.url).searchParams.get("state")!;
            yield* connections.handleCallback({
              platform: "threads",
              state,
              code: "fixture",
              error: null,
              errorReason: null,
            });
            expect(grant.authorizationId).toBeTruthy();
            return grant.authorizationId;
          });
        const first = yield* connect();
        const before = (yield* connections.list(workspaceId, 10, 0, first))
          .data[0]!;
        const second = yield* connect();
        expect(second).not.toBe(first);
        expect(
          (yield* connections.list(workspaceId, 10, 0, first)).data
        ).toEqual([]);
        expect(
          (yield* connections.list(workspaceId, 10, 0, second)).data
        ).toMatchObject([{ id: before.id, authorizationId: second }]);
      }).pipe(Effect.provide(makeLayer()))
    );
  } finally {
    request.mockRestore();
  }
});

it("refuses another provider's state before calling its adapter", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected request"));
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const user = yield* (yield* IdentityService).resolve({
          sub: crypto.randomUUID(),
        });
        const connections = yield* ConnectionsService;
        const grant = yield* connections.mint(
          user.personalWorkspace!.id,
          "THREADS",
          { userId: user.user.id, credential: "session", scopes: "full" }
        );
        const state = new URL(grant.url).searchParams.get("state")!;
        const mismatch = yield* connections
          .handleCallback({
            platform: "facebook",
            state,
            code: "private-code",
            error: null,
            errorReason: null,
          })
          .pipe(Effect.result);
        expect(mismatch).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ConflictError" },
        });
        expect(request).not.toHaveBeenCalled();
        const denied = yield* connections.handleCallback({
          platform: "threads",
          state,
          code: null,
          error: "access_denied",
          errorReason: null,
        });
        expect(denied.verified.platform).toBe("THREADS");
        expect(request).not.toHaveBeenCalled();
      }).pipe(Effect.provide(makeLayer()))
    );
  } finally {
    request.mockRestore();
  }
});
