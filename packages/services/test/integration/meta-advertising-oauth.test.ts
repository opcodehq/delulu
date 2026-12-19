import type { AuthContext } from "@delulu/core";
import { metaTestDatabase } from "@delulu/db/testing/meta-advertising";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { IdentityService } from "../../src/identity";
import {
  installMetaRevision,
  retireMetaAttempts,
  retireMetaCredentials,
  seal,
  unseal,
} from "../../src/meta-advertising-attempt-store";
import {
  acceptMetaCode,
  cancelMetaAds,
  completeMetaAds,
  disconnectMetaAccount,
  listLinkedMetaAccounts,
  listMetaAccounts,
  metaAdCreatives,
  metaAdInventory,
  metaAdSets,
  metaAdsReport,
  metaAdsStatus,
  metaCampaignInventory,
  resumeMetaAds,
  startMetaAds,
} from "../../src/meta-advertising-oauth";
import { advertisingRunner } from "./advertising-fixture";

const { pg, create, drop } = metaTestDatabase();
const run = advertisingRunner(pg);
beforeAll(async () => {
  await run(create);
});
afterAll(async () => {
  await run(drop);
});
afterEach(() => vi.restoreAllMocks());

const app = {
  appId: "987654",
  secret: Redacted.make("meta-private-secret"),
  redirectUri: "https://dashboard.example.test/ads/meta",
};
const fixture = Effect.gen(function* () {
  const owner = yield* (yield* IdentityService).resolve({
    sub: crypto.randomUUID(),
  });
  const workspaceId = owner.personalWorkspace!.id;
  const auth: AuthContext = {
    userId: owner.user.id,
    credential: "session",
    scopes: "full",
  };
  const revision = yield* installMetaRevision(workspaceId, app);
  const start = yield* startMetaAds({ workspaceId, auth });
  const url = new URL(start.url);
  const input = {
    workspaceId,
    auth,
    attemptId: start.attemptId,
    proof: start.proof,
  };
  return { input, revision, url, state: url.searchParams.get("state")! };
});
const token = "acknowledged-private-token";
const issue = () => Response.json({ access_token: token });
function inspect(overrides: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return Response.json({
    data: {
      type: "USER",
      app_id: app.appId,
      user_id: "123",
      is_valid: true,
      scopes: ["ads_read"],
      expires_at: now + 3600,
      data_access_expires_at: now + 1800,
      ...overrides,
    },
  });
}
const account = (id: string) => ({
  id: "act_" + id,
  account_id: id,
  account_status: 1,
  currency: "USD",
  timezone_name: "America/New_York",
  name: "Account " + id,
  access_token: "ignored",
});
const mock = () =>
  vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected network request"));
const selecting = async () => {
  const { input, state, revision } = await run(fixture);
  const send = mock()
    .mockResolvedValueOnce(issue())
    .mockResolvedValueOnce(inspect());
  await run(acceptMetaCode(input, state, "example-code"));
  return { input, send, revision };
};

describe("private Meta advertising consent", () => {
  it("persists the issued token before verification and never exchanges a code again", async () => {
    const { input, state } = await run(fixture);
    const send = mock()
      .mockResolvedValueOnce(issue())
      .mockRejectedValueOnce(new Error("interrupted"))
      .mockResolvedValueOnce(inspect());
    expect(
      await run(acceptMetaCode(input, state, "code").pipe(Effect.flip))
    ).toMatchObject({ reason: "unavailable" });
    expect(await run(metaAdsStatus(input))).toEqual({ phase: "received" });
    expect(
      await run(acceptMetaCode(input, state, "code").pipe(Effect.flip))
    ).toMatchObject({ reason: "conflict" });
    expect(await run(resumeMetaAds(input))).toEqual({ phase: "selecting" });
    expect(send).toHaveBeenCalledTimes(3);
    expect(
      send.mock.calls.map(([url]) => new URL(String(url)).pathname)
    ).toEqual([
      "/v25.0/oauth/access_token",
      "/v25.0/debug_token",
      "/v25.0/debug_token",
    ]);
  });

  it("seals empty-page continuation, ignores provider links and checks the principal", async () => {
    const { input, send } = await selecting();
    send.mockResolvedValueOnce(
      Response.json({
        data: [],
        paging: {
          next: "https://example.test/?access_token=private",
          cursors: { after: "provider-cursor" },
        },
      })
    );
    const first = await run(listMetaAccounts(input));
    expect(first.accounts).toEqual([]);
    expect(first.nextCursor).toBeTruthy();
    expect(JSON.stringify(first)).not.toContain("provider-cursor");
    expect(
      await run(
        listMetaAccounts(input, first.nextCursor + " ").pipe(Effect.flip)
      )
    ).toMatchObject({ reason: "invalid" });
    const other = await run(fixture);
    expect(
      await run(
        metaAdsStatus({ ...input, auth: other.input.auth }).pipe(Effect.flip)
      )
    ).toMatchObject({ _tag: "ForbiddenError" });
    expect(
      await run(
        metaAdsStatus({ ...input, proof: other.input.proof }).pipe(Effect.flip)
      )
    ).toMatchObject({ reason: "denied" });
    expect(send).toHaveBeenCalledTimes(3);
    send.mockResolvedValueOnce(
      Response.json({
        data: [account("7")],
        paging: { cursors: { after: "last" } },
      })
    );
    const last = await run(listMetaAccounts(input, first.nextCursor!));
    expect(last).toEqual({
      accounts: [
        {
          id: "act_7",
          name: "Account 7",
          currency: "USD",
          status: 1,
          timeZone: "America/New_York",
        },
      ],
      nextCursor: null,
    });
    const [url, init] = send.mock.calls[3]!;
    const target = new URL(String(url));
    expect(target.origin + target.pathname).toBe(
      "https://graph.facebook.com/v25.0/me/adaccounts"
    );
    expect(target.searchParams.get("after")).toBe("provider-cursor");
    expect(target.searchParams.get("appsecret_proof")).toHaveLength(64);
    expect(target.href).not.toContain(token);
    expect(init).toMatchObject({
      redirect: "manual",
      headers: { authorization: "Bearer " + token },
    });
  });

  it("commits the exact selected set and recovers a safe receipt on replay", async () => {
    const { input, send } = await selecting();
    const selection = {
      completionId: crypto.randomUUID(),
      accountIds: ["act_9", "act_7"],
    };
    const expected = { ...selection, accountIds: ["act_7", "act_9"] };
    send
      .mockResolvedValueOnce(Response.json(account("7")))
      .mockResolvedValueOnce(Response.json(account("9")))
      .mockResolvedValueOnce(inspect());
    expect(await run(completeMetaAds(input, selection))).toEqual(expected);
    expect(await run(completeMetaAds(input, expected))).toEqual(expected);
    expect(await run(metaAdsStatus(input))).toEqual({
      phase: "completed",
      receipt: expected,
    });
    expect(
      await run(
        completeMetaAds(input, { ...expected, accountIds: ["act_9"] }).pipe(
          Effect.flip
        )
      )
    ).toMatchObject({ reason: "conflict" });
    expect(
      await run(
        completeMetaAds(input, {
          ...expected,
          completionId: crypto.randomUUID(),
        }).pipe(Effect.flip)
      )
    ).toMatchObject({ reason: "conflict" });
    expect(send).toHaveBeenCalledTimes(5);
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const records =
          yield* sql`SELECT a.account_id,g.encrypted_token FROM meta_ad_grants g JOIN meta_ad_accounts a ON g.id=a.grant_id WHERE g.workspace_id=${input.workspaceId}`;
        expect(records).toHaveLength(2);
        expect(JSON.stringify(records)).not.toContain(token);
        expect(
          (yield* sql`SELECT encrypted_token FROM meta_ad_attempts WHERE id=${input.attemptId}`)[0]
            ?.encryptedToken
        ).toBeNull();
        expect(
          yield* sql`SELECT id FROM connections WHERE workspace_id=${input.workspaceId}`
        ).toEqual([]);
      })
    );
  });

  it("requires read-only consent, session authority, browser proof and application-bound state", async () => {
    const { input, url, state } = await run(fixture);
    const send = mock();
    expect(url.searchParams.get("scope")).toBe("ads_read");
    expect(url.searchParams.get("client_id")).toBe(app.appId);
    expect(url.href).not.toContain(input.proof);
    expect(
      await run(acceptMetaCode(input, state + "x", "code").pipe(Effect.flip))
    ).toMatchObject({ reason: "denied" });
    expect(
      await run(resumeMetaAds({ ...input, proof: "" }).pipe(Effect.flip))
    ).toMatchObject({ reason: "denied" });
    expect(
      await run(
        startMetaAds({
          ...input,
          auth: { ...input.auth, credential: "oauth" },
        }).pipe(Effect.flip)
      )
    ).toMatchObject({ reason: "denied" });
    await run(installMetaRevision(input.workspaceId, { ...app, appId: "123" }));
    expect(
      await run(acceptMetaCode(input, state, "code").pipe(Effect.flip))
    ).toMatchObject({ reason: "denied" });
    expect(send).not.toHaveBeenCalled();
  });

  it("only one racing callback exchanges the code and an unknown exchange stays uncertain", async () => {
    const { input, state } = await run(fixture);
    const send = mock();
    const outcomes = await Promise.all(
      [1, 2].map(() =>
        run(acceptMetaCode(input, state, "code").pipe(Effect.flip))
      )
    );
    expect(
      outcomes
        .map((error) => ("reason" in error ? error.reason : "other"))
        .sort()
    ).toEqual(["conflict", "uncertain"]);
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE meta_ad_attempts SET claimed_at=clock_timestamp()-interval '61 seconds' WHERE id=${input.attemptId}`;
      })
    );
    expect(await run(resumeMetaAds(input))).toEqual({ phase: "uncertain" });
    expect(
      await run(acceptMetaCode(input, state, "code").pipe(Effect.flip))
    ).toMatchObject({ reason: "uncertain" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    { app_id: "1" },
    { type: "PAGE" },
    { scopes: ["pages_read_engagement"] },
    { is_valid: false },
    { expires_at: 1 },
    { data_access_expires_at: 1 },
  ])("rejects unusable grant %j", async (override) => {
    const { input, state } = await run(fixture);
    const send = mock()
      .mockResolvedValueOnce(issue())
      .mockResolvedValueOnce(inspect(override));
    expect(
      await run(acceptMetaCode(input, state, "code").pipe(Effect.flip))
    ).toMatchObject({ _tag: "MetaAdsError" });
    expect(await run(listMetaAccounts(input).pipe(Effect.flip))).toMatchObject({
      reason: "conflict",
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("invalidates a cursor after a token change and rejects it on another attempt", async () => {
    const { input, send } = await selecting();
    send.mockResolvedValueOnce(
      Response.json({
        data: [],
        paging: { next: "link", cursors: { after: "one" } },
      })
    );
    const { nextCursor } = await run(listMetaAccounts(input));
    const start = await run(startMetaAds(input));
    const second = { ...input, attemptId: start.attemptId, proof: start.proof };
    send.mockResolvedValueOnce(issue()).mockResolvedValueOnce(inspect());
    await run(
      acceptMetaCode(
        second,
        new URL(start.url).searchParams.get("state")!,
        "another-code"
      )
    );
    expect(
      await run(listMetaAccounts(second, nextCursor!).pipe(Effect.flip))
    ).toMatchObject({ reason: "invalid" });
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [old] = yield* sql<{
          encryptedToken: string;
        }>`SELECT encrypted_token FROM meta_ad_attempts WHERE id=${input.attemptId}`;
        const encrypted = yield* seal(yield* unseal(old!.encryptedToken));
        yield* sql`UPDATE meta_ad_attempts SET encrypted_token=${encrypted} WHERE id=${input.attemptId}`;
      })
    );
    expect(
      await run(listMetaAccounts(input, nextCursor!).pipe(Effect.flip))
    ).toMatchObject({ reason: "invalid" });
    expect(send).toHaveBeenCalledTimes(5);
  });

  it("rejects empty, oversized, duplicate, noncanonical, and substituted selections", async () => {
    const { input, send } = await selecting();
    const completionId = crypto.randomUUID();
    const withManager = {
      completionId,
      accountIds: ["act_1"],
      manager: "act_2",
    };
    expect(
      await run(completeMetaAds(input, withManager).pipe(Effect.flip))
    ).toMatchObject({ reason: "invalid" });
    for (const accountIds of [
      [],
      ["act_1", "act_1"],
      ["1"],
      ["act_01"],
      ["act_1/ads"],
      Array.from({ length: 26 }, (_, i) => "act_" + (i + 1)),
    ]) {
      expect(
        await run(
          completeMetaAds(input, { completionId, accountIds }).pipe(Effect.flip)
        )
      ).toMatchObject({ reason: "invalid" });
    }
    expect(send).toHaveBeenCalledTimes(2);
    send.mockResolvedValueOnce(Response.json(account("2")));
    expect(
      await run(
        completeMetaAds(input, { completionId, accountIds: ["act_1"] }).pipe(
          Effect.flip
        )
      )
    ).toMatchObject({ reason: "denied" });
    expect(await run(metaAdsStatus(input))).toEqual({ phase: "selecting" });
  });

  it.each([
    "cancel",
    "expiry",
    "role",
    "rotation",
  ])("rechecks %s after an in-flight provider read", async (change) => {
    const { input, send } = await selecting();
    send.mockImplementationOnce(async () => {
      if (change === "cancel") {
        await run(cancelMetaAds(input));
      } else if (change === "rotation") {
        await run(
          installMetaRevision(input.workspaceId, { ...app, appId: "444" })
        );
      } else {
        await run(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            if (change === "role") {
              yield* sql`UPDATE workspace_members SET role='editor' WHERE workspace_id=${input.workspaceId} AND user_id=${input.auth.userId}`;
            } else {
              yield* sql`UPDATE meta_ad_attempts SET token_deadline=clock_timestamp()-interval '1 second' WHERE id=${input.attemptId}`;
            }
          })
        );
      }
      return Response.json({ data: [account("5")] });
    });
    expect(await run(listMetaAccounts(input).pipe(Effect.flip))).toMatchObject({
      reason:
        change === "expiry"
          ? "expired"
          : change === "cancel"
            ? "conflict"
            : "denied",
    });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("rolls back accounts, credentials and the receipt together when the last account insert fails", async () => {
    const { input, send } = await selecting();
    const selection = {
      completionId: crypto.randomUUID(),
      accountIds: ["act_10", "act_11"],
    };
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`ALTER TABLE meta_ad_accounts ADD CONSTRAINT simulated_failure CHECK (account_id <> 'act_11')`;
      })
    );
    send
      .mockResolvedValueOnce(Response.json(account("10")))
      .mockResolvedValueOnce(Response.json(account("11")))
      .mockResolvedValueOnce(inspect());
    expect(
      await run(completeMetaAds(input, selection).pipe(Effect.flip))
    ).toMatchObject({ _tag: "SqlError" });
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`ALTER TABLE meta_ad_accounts DROP CONSTRAINT simulated_failure`;
      })
    );
    expect(await run(metaAdsStatus(input))).toEqual({ phase: "selecting" });
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(
          yield* sql`SELECT id FROM meta_ad_grants WHERE workspace_id=${input.workspaceId}`
        ).toEqual([]);
        expect(
          yield* sql`SELECT account_id FROM meta_ad_accounts WHERE workspace_id=${input.workspaceId}`
        ).toEqual([]);
      })
    );
  });

  it("serializes matching concurrent completion requests", async () => {
    const { input, send } = await selecting();
    send.mockImplementation(async (url) =>
      String(url).includes("debug_token")
        ? inspect()
        : Response.json(account("2"))
    );
    const selection = {
      completionId: crypto.randomUUID(),
      accountIds: ["act_2"],
    };
    expect(
      await Promise.all([
        run(completeMetaAds(input, selection)),
        run(completeMetaAds(input, selection)),
      ])
    ).toEqual([selection, selection]);
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(
          yield* sql`SELECT id FROM meta_ad_grants WHERE workspace_id=${input.workspaceId}`
        ).toHaveLength(1);
      })
    );
  });

  it("erases abandoned tokens and rejects expired reads without calling Meta", async () => {
    const { input, send } = await selecting();
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE meta_ad_attempts SET expires_at=clock_timestamp()-interval '1 second' WHERE id=${input.attemptId}`;
        expect(yield* metaAdsStatus(input)).toEqual({ phase: "expired" });
        expect(yield* listMetaAccounts(input).pipe(Effect.flip)).toMatchObject({
          reason: "expired",
        });
        yield* retireMetaAttempts();
        expect(yield* retireMetaAttempts()).toBe(0);
        expect(
          (yield* sql`SELECT phase,encrypted_token FROM meta_ad_attempts WHERE id=${input.attemptId}`)[0]
        ).toEqual({ phase: "expired", encryptedToken: null });
      })
    );
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not save a grant when cancelled during the final token check", async () => {
    const { input, send } = await selecting();
    send
      .mockResolvedValueOnce(Response.json(account("7")))
      .mockImplementationOnce(async () => {
        await run(cancelMetaAds(input));
        return inspect();
      });
    expect(
      await run(
        completeMetaAds(input, {
          accountIds: ["act_7"],
          completionId: crypto.randomUUID(),
        }).pipe(Effect.flip)
      )
    ).toMatchObject({ reason: "conflict" });
    expect(await run(metaAdsStatus(input))).toEqual({ phase: "cancelled" });
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(
          yield* sql`SELECT id FROM meta_ad_grants WHERE workspace_id=${input.workspaceId}`
        ).toEqual([]);
      })
    );
  });

  it("accepts 25 accounts, rejects a reused completion ID and drops displaced grant material", async () => {
    const { input, send } = await selecting();
    send.mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/debug_token")) {
        return inspect();
      }
      if (path.endsWith("/oauth/access_token")) {
        return issue();
      }
      return Response.json(account(path.split("act_")[1]!));
    });
    const accountIds = Array.from({ length: 25 }, (_, i) => "act_" + (i + 1));
    const request = { accountIds, completionId: crypto.randomUUID() };
    await run(completeMetaAds(input, request));
    const old = (await run(listLinkedMetaAccounts(input))).accounts[0]!;
    const next = await run(startMetaAds(input));
    const second = { ...input, attemptId: next.attemptId, proof: next.proof };
    await run(
      acceptMetaCode(
        second,
        new URL(next.url).searchParams.get("state")!,
        "new-code"
      )
    );
    expect(
      await run(completeMetaAds(second, request).pipe(Effect.flip))
    ).toMatchObject({ reason: "conflict" });
    const result = await run(
      completeMetaAds(second, { accountIds, completionId: crypto.randomUUID() })
    );
    expect(
      await run(
        disconnectMetaAccount(input, {
          accountId: old.id,
          grantId: old.grantId,
        })
      )
    ).toEqual({ disconnected: false });
    expect(result.accountIds).toHaveLength(25);
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(
          yield* sql`SELECT id FROM meta_ad_grants WHERE workspace_id=${input.workspaceId}`
        ).toHaveLength(1);
        expect(
          yield* sql`SELECT account_id FROM meta_ad_accounts WHERE workspace_id=${input.workspaceId}`
        ).toHaveLength(25);
      })
    );
  });

  it("validates the stored receipt and exposes no private envelope fields", async () => {
    const { input, send } = await selecting();
    const selection = {
      accountIds: ["act_1"],
      completionId: crypto.randomUUID(),
    };
    send
      .mockResolvedValueOnce(Response.json(account("1")))
      .mockResolvedValueOnce(inspect());
    await run(completeMetaAds(input, selection));
    await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE meta_ad_attempts SET receipt=receipt || '{"encryptedSecret":"not public","accessToken":"private"}'::jsonb WHERE id=${input.attemptId}`;
        expect(yield* metaAdsStatus(input)).toEqual({
          phase: "completed",
          receipt: selection,
        });
        yield* sql`UPDATE meta_ad_attempts SET receipt='{}'::jsonb WHERE id=${input.attemptId}`;
        expect(yield* metaAdsStatus(input).pipe(Effect.flip)).toMatchObject({
          reason: "invalid",
        });
      })
    );
  });

  it.each([
    { data: [account("2"), account("2")] },
    { data: [{ ...account("3"), id: "act_5" }] },
    { data: [{ ...account("3"), account_status: 2 ** 32 }] },
    { data: [], paging: { next: "https://untrusted.example" } },
  ])("rejects inconsistent pagination or account identities", async (response) => {
    const { input, send } = await selecting();
    send.mockResolvedValueOnce(Response.json(response));
    expect(await run(listMetaAccounts(input).pipe(Effect.flip))).toMatchObject({
      reason: "invalid",
    });
  });
});

it("paginates linked accounts and drops only the last grant reference on disconnect", async () => {
  const { input, send } = await selecting();
  send
    .mockResolvedValueOnce(Response.json(account("1")))
    .mockResolvedValueOnce(inspect());
  await run(
    completeMetaAds(input, {
      accountIds: ["act_1"],
      completionId: crypto.randomUUID(),
    })
  );
  const grantId = (await run(listLinkedMetaAccounts(input))).accounts[0]!
    .grantId;
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO meta_ad_accounts(workspace_id,account_id,grant_id,name,currency,time_zone,account_status)
 SELECT ${input.workspaceId},'act_'||n,${grantId},'Name','USD','UTC',1 FROM generate_series(2,26) n`;
    })
  );
  const page = await run(listLinkedMetaAccounts(input));
  expect(page.accounts).toHaveLength(25);
  const last = await run(listLinkedMetaAccounts(input, page.nextCursor!));
  expect(last.nextCursor).toBeNull();
  const all = [...page.accounts, ...last.accounts];
  expect(new Set(all.map((row) => row.id)).size).toBe(26);
  for (const row of page.accounts) {
    expect(
      await run(disconnectMetaAccount(input, { accountId: row.id, grantId }))
    ).toEqual({ disconnected: true });
  }
  expect((await run(listLinkedMetaAccounts(input))).accounts).toEqual(
    last.accounts
  );
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE meta_ad_grants SET expires_at=now()-interval '1 hour' WHERE id=${grantId}`;
      expect((yield* listLinkedMetaAccounts(input)).accounts[0]?.access).toBe(
        "expired"
      );
      yield* installMetaRevision(input.workspaceId, { ...app, appId: "444" });
      expect((yield* listLinkedMetaAccounts(input)).accounts[0]?.access).toBe(
        "retired"
      );
      yield* disconnectMetaAccount(input, {
        accountId: last.accounts[0]!.id,
        grantId,
      });
      expect(
        yield* sql`SELECT id FROM meta_ad_grants WHERE id=${grantId}`
      ).toHaveLength(0);
    })
  );
});

it("scrubs expired grant tokens in bounded batches and clears active tokens on app rotation", async () => {
  const { input, revision } = await run(fixture);
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO meta_ad_grants(id,workspace_id,revision_id,mode,subject,encrypted_token,expires_at)
 SELECT gen_random_uuid(),${input.workspaceId},${revision},'report','synthetic','encrypted-fixture',
 CASE WHEN n<=101 THEN now()-interval '1 minute' ELSE now()+interval '1 hour' END FROM generate_series(1,102) n`;
      const counts = () =>
        sql`SELECT count(*)::int AS grants,count(encrypted_token)::int AS tokens FROM meta_ad_grants WHERE workspace_id=${input.workspaceId}`;
      expect((yield* retireMetaCredentials()).grants).toBe(100);
      expect((yield* retireMetaCredentials()).grants).toBe(1);
      expect((yield* retireMetaCredentials()).grants).toBe(0);
      expect(yield* counts()).toEqual([{ grants: 102, tokens: 1 }]);
      yield* installMetaRevision(input.workspaceId, { ...app, appId: "444" });
      expect(yield* counts()).toEqual([{ grants: 102, tokens: 0 }]);
    })
  );
});

const linkedReport = async () => {
  const { input, send } = await selecting();
  send
    .mockResolvedValueOnce(Response.json(account("1")))
    .mockResolvedValueOnce(inspect());
  await run(
    completeMetaAds(input, {
      accountIds: ["act_1"],
      completionId: crypto.randomUUID(),
    })
  );
  const { grantId } = (await run(listLinkedMetaAccounts(input))).accounts[0]!;
  send.mockClear();
  const query = {
    accountId: "act_1",
    grantId,
    level: "campaign",
    since: "2026-05-01",
    until: "2026-05-31",
  } as const;
  return { input, query, send };
};
const insight = {
  account_id: "1",
  account_currency: "USD",
  date_start: "2026-05-01",
  date_stop: "2026-05-31",
  spend: "123456789012345678.90",
  impressions: "0",
  campaign_id: "22",
  campaign_name: "Launch",
  attribution_setting: "7d_click",
  actions: [
    { action_type: "purchase", value: "1.25", access_token: "private" },
    { action_type: "link_click", value: "0" },
  ],
  action_values: [
    { action_type: "lead", value: "12.00" },
    { action_type: "purchase", value: "987654321098765432.123" },
  ],
  access_token: "private",
};
it("groups Meta spend and actions by day within the requested period", async () => {
  const { input, query, send } = await linkedReport();
  const daily = { ...query, breakdown: "day" as const };
  const day = (date: string) => ({
    ...insight,
    date_start: date,
    date_stop: date,
  });
  for (const data of [
    [insight],
    [day(query.since), day(query.since)],
    [day("2026-04-30")],
    [day("2026-05-32")],
  ]) {
    send
      .mockResolvedValueOnce(Response.json(account("1")))
      .mockResolvedValueOnce(Response.json({ data }));
    expect(await run(Effect.flip(metaAdsReport(input, daily)))).toMatchObject({
      reason: "invalid",
    });
  }
  send.mockResolvedValueOnce(Response.json(account("1"))).mockResolvedValueOnce(
    Response.json({
      data: [
        day(query.since),
        { ...day(query.until), spend: "0", actions: [], action_values: [] },
      ],
    })
  );
  const result = await run(metaAdsReport(input, daily));
  expect(result).toMatchObject({
    breakdown: "day",
    rows: [
      { id: "22", date: query.since, spend: insight.spend },
      { id: "22", date: query.until, spend: "0", actions: [] },
    ],
  });
  expect(result.rows[0]?.actions?.[0]?.count).toBe("1.25");
  expect(
    new URL(String(send.mock.calls.at(-1)?.[0])).searchParams.get(
      "time_increment"
    )
  ).toBe("1");
});
it("reports exact spend, binds cursors to the account and dates and never follows provider URLs", async () => {
  const { input, query, send } = await linkedReport();
  send.mockResolvedValueOnce(Response.json(account("1"))).mockResolvedValueOnce(
    Response.json({
      data: [insight],
      paging: {
        next: "https://example.net/leak?access_token=secret",
        cursors: { after: "provider-private" },
      },
    })
  );
  const first = await run(metaAdsReport(input, query));
  expect(first.rows).toEqual([
    {
      id: "22",
      name: "Launch",
      campaignId: "22",
      adSetId: null,
      spend: insight.spend,
      impressions: "0",
      clicks: null,
      attributionSetting: "7d_click",
      actions: [
        { type: "purchase", count: "1.25", value: "987654321098765432.123" },
        { type: "link_click", count: "0", value: null },
        { type: "lead", count: null, value: "12.00" },
      ],
    },
  ]);
  expect(JSON.stringify(first)).not.toContain("private");
  const cursor = first.nextCursor!;
  expect(cursor).toBeTruthy();
  for (const modified of [
    { breakdown: "day" as const },
    { since: "2026-05-02" },
    { level: "ad" as const },
    { cursor: cursor + "x" },
  ]) {
    expect(
      await run(
        metaAdsReport(input, { ...query, cursor, ...modified }).pipe(
          Effect.flip
        )
      )
    ).toMatchObject({ reason: "invalid" });
  }
  expect(send).toHaveBeenCalledTimes(2);
  send
    .mockResolvedValueOnce(Response.json(account("1")))
    .mockResolvedValueOnce(Response.json({ data: [] }));
  expect(await run(metaAdsReport(input, { ...query, cursor }))).toMatchObject({
    rows: [],
    nextCursor: null,
  });
  const [url, options] = send.mock.calls[3]!;
  const endpoint = new URL(String(url));
  expect(endpoint.origin + endpoint.pathname).toBe(
    "https://graph.facebook.com/v25.0/act_1/insights"
  );
  expect(endpoint.searchParams.get("after")).toBe("provider-private");
  expect(endpoint.searchParams.get("level")).toBe("campaign");
  expect(endpoint.searchParams.get("fields")?.split(",")).toEqual(
    expect.arrayContaining(["actions", "action_values"])
  );
  expect(endpoint.searchParams.has("access_token")).toBe(false);
  expect(endpoint.searchParams.get("appsecret_proof")).toHaveLength(64);
  expect(JSON.parse(endpoint.searchParams.get("time_range")!)).toEqual({
    since: query.since,
    until: query.until,
  });
  expect(options).toMatchObject({
    redirect: "manual",
    headers: { authorization: "Bearer " + token },
  });
});
it("keeps a missing action breakdown distinct from an explicitly empty one", async () => {
  const { input, query, send } = await linkedReport();
  send.mockResolvedValueOnce(Response.json(account("1"))).mockResolvedValueOnce(
    Response.json({
      data: [
        { ...insight, actions: undefined, action_values: undefined },
        { ...insight, campaign_id: "23", actions: [], action_values: null },
      ],
    })
  );
  const report = await run(metaAdsReport(input, query));
  expect(report.rows.map((row) => row.actions)).toEqual([null, []]);
});
it("rejects foreign, duplicated, malformed or out-of-period insight rows", async () => {
  const { input, query, send } = await linkedReport();
  for (const data of [
    [insight, insight],
    ...[
      { account_id: "2" },
      { account_currency: "EUR" },
      { date_stop: "2026-04-30" },
      { ad_id: "33" },
      { campaign_id: undefined },
      { spend: "1e4" },
      { clicks: "-1" },
      { actions: [insight.actions[0], insight.actions[0]] },
      { action_values: [insight.action_values[0], insight.action_values[0]] },
      { actions: [{ action_type: "lead", value: "-1" }] },
      { action_values: [{ action_type: "lead", value: "NaN" }] },
    ].map((change) => [{ ...insight, ...change }]),
  ]) {
    send
      .mockResolvedValueOnce(Response.json(account("1")))
      .mockResolvedValueOnce(Response.json({ data }));
    expect(
      await run(metaAdsReport(input, query).pipe(Effect.flip))
    ).toMatchObject({ reason: "invalid" });
  }
});
it("withholds results when a grant is disconnected while Meta reads the report", async () => {
  const { input, query, send } = await linkedReport();
  send
    .mockResolvedValueOnce(Response.json(account("1")))
    .mockImplementationOnce(async () => {
      await run(disconnectMetaAccount(input, query));
      return Response.json({ data: [insight] });
    });
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(
      await run(metaAdsReport(input, query).pipe(Effect.flip))
    ).toMatchObject({ reason: "denied" });
  }
  expect(send).toHaveBeenCalledTimes(2);
});
it("checks account and grant identity, expiry and retirement before provider traffic", async () => {
  const { input, query, send } = await linkedReport();
  for (const change of [
    { accountId: "act_2" },
    { grantId: crypto.randomUUID() },
  ]) {
    expect(
      await run(metaAdsReport(input, { ...query, ...change }).pipe(Effect.flip))
    ).toMatchObject({ reason: "denied" });
  }
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE meta_ad_grants SET subject='456' WHERE id=${query.grantId}`;
      expect(
        yield* metaAdsReport(input, query).pipe(Effect.flip)
      ).toMatchObject({ reason: "denied" });
      yield* sql`UPDATE meta_ad_grants SET subject='123',expires_at=now() WHERE id=${query.grantId}`;
      expect(
        yield* metaAdsReport(input, query).pipe(Effect.flip)
      ).toMatchObject({ reason: "denied" });
      yield* installMetaRevision(input.workspaceId, { ...app, appId: "88" });
      expect(
        yield* metaAdsReport(input, query).pipe(Effect.flip)
      ).toMatchObject({ reason: "denied" });
    })
  );
  expect(send).not.toHaveBeenCalled();
});

it("keeps ad set and ad hierarchy and fails closed on access loss or rate limits", async () => {
  const { input, query, send } = await linkedReport();
  for (const level of ["adset", "ad"] as const) {
    const item = {
      ...insight,
      adset_id: "44",
      adset_name: "Group",
      ...(level === "ad" ? { ad_id: "66", ad_name: "Post" } : {}),
    };
    send
      .mockResolvedValueOnce(Response.json(account("1")))
      .mockResolvedValueOnce(Response.json({ data: [item] }));
    const report = await run(metaAdsReport(input, { ...query, level }));
    expect(report.rows).toMatchObject([
      {
        id: level === "ad" ? "66" : "44",
        name: level === "ad" ? "Post" : "Group",
        adSetId: "44",
        campaignId: "22",
      },
    ]);
  }
  for (const status of [403, 429]) {
    send
      .mockResolvedValueOnce(Response.json(account("1")))
      .mockResolvedValueOnce(new Response("sensitive", { status }));
    expect(
      await run(metaAdsReport(input, query).pipe(Effect.flip))
    ).toMatchObject({ reason: status === 403 ? "denied" : "unavailable" });
  }
  expect(send).toHaveBeenCalledTimes(8);
});
it("isolates the creative inventory from spend, foreign accounts and report cursors", async () => {
  const { input, query, send } = await linkedReport();
  const selection = { accountId: query.accountId, grantId: query.grantId };
  const creative = {
    id: "66",
    account_id: "1",
    name: "Launch",
    object_type: "VIDEO",
    status: "ACTIVE",
    body: "private",
    spend: "123.4",
  };
  send.mockResolvedValueOnce(Response.json(account("1"))).mockResolvedValueOnce(
    Response.json({
      data: [creative],
      paging: { next: "untrusted", cursors: { after: "opaque" } },
    })
  );
  const first = await run(metaAdCreatives(input, selection));
  expect(first.creatives).toEqual([
    { id: "66", name: "Launch", objectType: "VIDEO", status: "ACTIVE" },
  ]);
  expect(new URL(String(send.mock.calls[1]![0])).pathname).toBe(
    "/v25.0/act_1/adcreatives"
  );
  expect(
    await run(
      metaAdsReport(input, { ...query, cursor: first.nextCursor! }).pipe(
        Effect.flip
      )
    )
  ).toMatchObject({ reason: "invalid" });
  expect(send).toHaveBeenCalledTimes(2);
  send
    .mockResolvedValueOnce(Response.json(account("1")))
    .mockResolvedValueOnce(
      Response.json({ data: [{ ...creative, account_id: "2" }] })
    );
  expect(
    await run(
      metaAdCreatives(input, { ...selection, cursor: first.nextCursor! }).pipe(
        Effect.flip
      )
    )
  ).toMatchObject({ reason: "invalid" });
});

it("binds ad set pages to the grant and rejects mixed account or duplicate IDs", async () => {
  const { input, query, send } = await linkedReport();
  const selection = { accountId: query.accountId, grantId: query.grantId };
  const item = {
    account_id: "1",
    campaign_id: "2",
    id: "3",
    status: "PAUSED",
    effective_status: "PAUSED",
  };
  const supply = (data: unknown[], paging?: object) =>
    send
      .mockResolvedValueOnce(Response.json(account("1")))
      .mockResolvedValueOnce(Response.json({ data, paging }));
  supply([item], { next: "untrusted", cursors: { after: "opaque" } });
  const first = await run(metaAdSets(input, selection));
  expect(first.adSets).toMatchObject([
    {
      id: "3",
      dailyBudgetMinor: null,
      countries: null,
      publisherPlatforms: null,
    },
  ]);
  expect(first.nextCursor).toBeTruthy();
  const next = { ...selection, cursor: first.nextCursor! };
  expect(
    await run(metaAdCreatives(input, next).pipe(Effect.flip))
  ).toMatchObject({ reason: "invalid" });
  expect(send).toHaveBeenCalledTimes(2);
  supply([]);
  expect(await run(metaAdSets(input, next))).toMatchObject({
    adSets: [],
    nextCursor: null,
  });
  const url = new URL(String(send.mock.calls[3]![0]));
  expect(url.pathname).toBe("/v25.0/act_1/adsets");
  expect(url.searchParams.get("after")).toBe("opaque");
  expect(url.searchParams.get("limit")).toBe("25");
  for (const data of [
    [item, item],
    [item, { ...item, account_id: "9", id: "4" }],
  ]) {
    supply(data);
    expect(
      await run(metaAdSets(input, selection).pipe(Effect.flip))
    ).toMatchObject({ reason: "invalid" });
  }
});

it("keeps ad and creative ownership together while allowing creative reuse", async () => {
  const { input, query, send } = await linkedReport();
  const selection = { accountId: query.accountId, grantId: query.grantId };
  const creative = { id: "55", account_id: "1", body: "private" };
  const ad = {
    id: "66",
    account_id: "1",
    campaign_id: "22",
    adset_id: "44",
    status: "ACTIVE",
    effective_status: "CAMPAIGN_PAUSED",
    creative,
  };
  const supply = (data: unknown[], paging?: object) =>
    send
      .mockResolvedValueOnce(Response.json(account("1")))
      .mockResolvedValueOnce(Response.json({ data, paging }));
  supply([ad, { ...ad, id: "67" }, { ...ad, id: "68", creative: null }], {
    next: "https://untrusted.test",
    cursors: { after: "ads-2" },
  });
  const first = await run(metaAdInventory(input, selection));
  const summary = { id: "55", name: null, status: null, objectType: null };
  expect(first.ads.map((item) => item.creative)).toEqual([
    summary,
    summary,
    null,
  ]);
  const url = new URL(String(send.mock.calls[1]![0]));
  expect(url.pathname).toBe("/v25.0/act_1/ads");
  expect(url.searchParams.get("fields")).toContain(
    "creative{account_id,id,name,status,object_type}"
  );
  expect(first.nextCursor).toBeTruthy();
  const next = { ...selection, cursor: first.nextCursor! };
  for (const read of [metaAdSets, metaAdCreatives]) {
    expect(await run(read(input, next).pipe(Effect.flip))).toMatchObject({
      reason: "invalid",
    });
  }
  expect(send).toHaveBeenCalledTimes(2);
  supply([]);
  expect(await run(metaAdInventory(input, next))).toMatchObject({
    ads: [],
    nextCursor: null,
  });
  const second = new URL(String(send.mock.calls[3]![0]));
  expect(second.origin).toBe(url.origin);
  expect(second.searchParams.get("after")).toBe("ads-2");
  for (const data of [
    [ad, ad],
    [{ ...ad, account_id: "9", creative: null }],
    [{ ...ad, creative: { ...creative, account_id: "9" } }],
  ]) {
    supply(data);
    expect(
      await run(metaAdInventory(input, selection).pipe(Effect.flip))
    ).toMatchObject({ reason: "invalid" });
  }
});

it("isolates Meta campaign inventory from dated reports and ad set pages", async () => {
  const { input, query, send } = await linkedReport();
  const selection = { accountId: query.accountId, grantId: query.grantId };
  const item = {
    id: "33",
    account_id: "1",
    status: "ACTIVE",
    effective_status: "PAUSED",
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
  };
  const supply = (data: unknown[], paging?: object) =>
    send
      .mockResolvedValueOnce(Response.json(account("1")))
      .mockResolvedValueOnce(Response.json({ data, paging }));
  supply([item], { next: "untrusted", cursors: { after: "opaque" } });
  const first = await run(metaCampaignInventory(input, selection));
  expect(first.campaigns).toMatchObject([
    {
      id: "33",
      name: null,
      objective: null,
      bidStrategy: item.bid_strategy,
      dailyBudgetMinor: null,
      lifetimeBudgetMinor: null,
    },
  ]);
  expect(first.nextCursor).toBeTruthy();
  const next = { ...selection, cursor: first.nextCursor! };
  expect(await run(metaAdSets(input, next).pipe(Effect.flip))).toMatchObject({
    reason: "invalid",
  });
  expect(
    await run(metaAdsReport(input, { ...query, ...next }).pipe(Effect.flip))
  ).toMatchObject({ reason: "invalid" });
  expect(send).toHaveBeenCalledTimes(2);
  supply([]);
  expect(await run(metaCampaignInventory(input, next))).toMatchObject({
    campaigns: [],
    nextCursor: null,
  });
  const url = new URL(String(send.mock.calls[3]![0]));
  expect(url.pathname).toBe("/v25.0/act_1/campaigns");
  expect(url.searchParams.get("after")).toBe("opaque");
  expect(url.searchParams.get("limit")).toBe("25");
  expect(url.searchParams.get("fields")).toContain("bid_strategy");
  for (const data of [[item, item], [{ ...item, account_id: "2" }]]) {
    supply(data);
    expect(
      await run(metaCampaignInventory(input, selection).pipe(Effect.flip))
    ).toMatchObject({ reason: "invalid" });
  }
});
