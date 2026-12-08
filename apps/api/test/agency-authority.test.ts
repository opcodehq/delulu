import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import { MemberId, makeId, WorkspaceId } from "@delulu/core";
import {
  ClerkTokenVerifier,
  IdentityService,
  RateLimiterService,
} from "@delulu/services";
import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, describe, expect, it } from "vitest";
import { buildWebHandler } from "../src/app";
import { makeBaseLayer } from "../src/base-layer";
import type { Env } from "../src/env";

const subject = `agency_authority_${crypto.randomUUID()}`;
const base = makeBaseLayer(
  {
    DATABASE_URL:
      process.env.DATABASE_URL ??
      "postgres://delulu:delulu@localhost:5432/delulu",
    AS_SIGNING_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString(),
  } as Env,
  {
    rateLimiter: RateLimiterService.inMemoryLayer({ sessionPerMinute: 100 }),
    clerk: Layer.succeed(
      ClerkTokenVerifier,
      ClerkTokenVerifier.of({
        verify: (token) =>
          token === "owner"
            ? Effect.succeed({ sub: subject })
            : Effect.fail(
                new UnauthorizedError({ message: "Invalid session" })
              ),
      })
    ),
  }
);
const { handler, dispose } = buildWebHandler(base);
const call = (path: string, method = "GET", payload?: unknown) =>
  (handler as (request: Request) => Promise<Response>)(
    new Request(`http://api.test${path}`, {
      method,
      headers: {
        authorization: "Bearer owner",
        ...(payload ? { "content-type": "application/json" } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
    })
  );
afterAll(() => dispose());

describe("agency HTTP concurrency and revocation", () => {
  it("keeps brand administration and agency financial authority independent", async () => {
    const created = await call("/v1/agencies", "POST", {
      name: "Financial Isolation Studio",
    });
    expect(created.status).toBe(200);
    const agency = (await created.json()) as { id: string };
    const financialPath = `/v1/agencies/${agency.id}/billing-account`;
    expect((await call(financialPath)).status).toBe(200);
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM billing_account_members WHERE billing_account_id IN
        (SELECT id FROM billing_accounts WHERE agency_id = ${agency.id})`;
        yield* sql`UPDATE agency_members SET role = 'admin' WHERE agency_id = ${agency.id}`;
      }).pipe(Effect.provide(base))
    );
    expect((await call(`/v1/agencies/${agency.id}/brand`)).status).toBe(200);
    expect((await call(financialPath)).status).toBe(403);
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO billing_account_members (billing_account_id, user_id, role)
        SELECT b.id, u.id, 'admin' FROM billing_accounts b, users u
        WHERE b.agency_id = ${agency.id} AND u.external_id = ${subject}`;
        yield* sql`DELETE FROM agency_members WHERE agency_id = ${agency.id}`;
      }).pipe(Effect.provide(base))
    );
    expect((await call(`/v1/agencies/${agency.id}/brand`)).status).toBe(403);
    const financial = await call(financialPath);
    expect(financial.status).toBe(200);
    expect(await financial.json()).toMatchObject({
      kind: "agency",
      agencyId: agency.id,
      role: "admin",
      status: "unfunded",
    });
  });

  it("allows approver publishing reads and denies authoring, accounts and financial APIs", async () => {
    const workspaceId = makeId(WorkspaceId);
    await Effect.runPromise(
      Effect.gen(function* () {
        const identity = yield* IdentityService;
        const sql = yield* SqlClient.SqlClient;
        const reviewer = yield* identity.resolve({ sub: subject });
        const payer = yield* identity.resolve({
          sub: `approver_payer_${crypto.randomUUID()}`,
        });
        yield* sql`INSERT INTO workspaces (id, name, billing_owner_user_id)
        VALUES (${workspaceId}, 'Approval customer', ${payer.user.id})`;
        yield* sql`INSERT INTO workspace_members (id, workspace_id, user_id, role)
          VALUES (${makeId(MemberId)}, ${workspaceId}, ${reviewer.user.id}, 'approver')`;
      }).pipe(Effect.provide(base))
    );
    expect((await call(`/v1/workspaces/${workspaceId}/posts`)).status).toBe(
      200
    );
    expect((await call(`/v1/workspaces/${workspaceId}/reviews`)).status).toBe(
      200
    );
    const denied = await call(`/v1/workspaces/${workspaceId}/posts`, "POST", {
      groups: [
        {
          id: "post_group_123456789012",
          isDefault: true,
          segments: [{ text: "Forbidden authoring", media: [] }],
        },
      ],
      targets: [],
      intent: "draft",
    });
    expect(denied.status).toBe(403);
    for (const suffix of [
      "connections",
      "analytics/operational",
      "billing/subscription",
      "billing/usage",
      "members",
      "api-keys",
    ]) {
      expect(
        (await call(`/v1/workspaces/${workspaceId}/${suffix}`)).status,
        suffix
      ).toBe(403);
    }
  });

  it("accepts the canonical client path and commits only one simultaneous brand edit", async () => {
    const created = await call("/v1/agencies", "POST", {
      name: "Concurrent HTTP Studio",
    });
    expect(created.status).toBe(200);
    const agency = (await created.json()) as { id: string };
    expect((await call("/v1/agencies")).status).toBe(200);
    const path = `/v1/agencies/${agency.id}/brand`;
    const responses = await Promise.all(
      ["First", "Second"].map((displayName) =>
        call(path, "PATCH", {
          expectedRevision: 1,
          displayName,
          accentColor: "#112233",
        })
      )
    );
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    const winner = await responses
      .find((response) => response.status === 200)!
      .json();
    expect(await (await call(path)).json()).toEqual(winner);
    expect(winner.revision).toBe(2);
  });

  it("does not restore agency authority when a removed member authenticates again", async () => {
    const created = await call("/v1/agencies", "POST", {
      name: "Removed HTTP Studio",
    });
    expect(created.status).toBe(200);
    const agency = (await created.json()) as { id: string };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM agency_members WHERE agency_id = ${agency.id}`;
      }).pipe(Effect.provide(base))
    );
    expect((await call(`/v1/agencies/${agency.id}/brand`)).status).toBe(403);
    const list = (await (await call("/v1/agencies")).json()) as {
      data: { id: string }[];
    };
    expect(list.data.map((item) => item.id)).not.toContain(agency.id);
    const denied = await call(`/v1/agencies/${agency.id}/brand`, "PATCH", {
      expectedRevision: 1,
      displayName: "Forbidden",
      accentColor: "#112233",
    });
    expect(denied.status).toBe(403);
  });
});
