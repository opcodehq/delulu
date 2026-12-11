import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import {
  ClerkTokenVerifier,
  type JobIntent,
  RateLimiterService,
} from "@delulu/services";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { buildWebHandler } from "../src/app";
import { makeBaseLayer } from "../src/base-layer";
import type { Env } from "../src/env";

const subject = `agency_customer_http_${crypto.randomUUID()}`;
const queued: JobIntent[] = [];
const invitationTokenPattern = /^[a-f0-9]{64}$/;
const base = makeBaseLayer(
  {
    JOBS: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (request: Request) => {
          queued.push((await request.json()) as JobIntent);
          return Response.json({});
        },
      }),
    },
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
          token === "owner" || token === "outsider"
            ? Effect.succeed({ sub: `${subject}_${token}` })
            : Effect.fail(
                new UnauthorizedError({ message: "Invalid session" })
              ),
      })
    ),
  }
);
const { handler, dispose } = buildWebHandler(base);
const call = (
  path: string,
  method = "GET",
  payload?: unknown,
  token = "owner"
) =>
  (handler as (request: Request) => Promise<Response>)(
    new Request(`http://api.test${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(payload ? { "content-type": "application/json" } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
    })
  );
afterAll(() => dispose());

describe("agency customer HTTP contracts", () => {
  it("creates an account-owned customer and keeps financial APIs and unfunded writes closed", async () => {
    const agencyResponse = await call("/v1/agencies", "POST", {
      name: "Customer HTTP studio",
    });
    expect(agencyResponse.status).toBe(200);
    const agency = (await agencyResponse.json()) as { id: string };
    const path = `/v1/agencies/${agency.id}/customers`;
    const input = {
      name: "HTTP customer",
      idempotencyKey: crypto.randomUUID(),
      grantCreatorAccess: true,
    };
    const created = await call(path, "POST", input);
    expect(created.status).toBe(200);
    const customer = (await created.json()) as {
      id: string;
      billingStatus: string;
    };
    expect(customer.billingStatus).toBe("unfunded");
    expect(await (await call(path, "POST", input)).json()).toEqual(customer);
    expect((await call(path, "GET", undefined, "outsider")).status).toBe(403);
    const memberships = (await (await call("/v1/me/workspaces")).json()) as {
      data: { workspaceId: string; agencyId: string | null; role: string }[];
    };
    expect(
      memberships.data.find((item) => item.workspaceId === customer.id)
    ).toMatchObject({ agencyId: agency.id, role: "admin" });
    expect((await call(`/v1/workspaces/${customer.id}/posts`)).status).toBe(
      200
    );
    const write = await call(`/v1/workspaces/${customer.id}/posts`, "POST", {
      groups: [],
      targets: [],
    });
    expect(write.status).toBe(403);
    expect(await write.json()).toMatchObject({
      error: { message: expect.stringContaining("agency") },
    });
    expect(
      (await call(`/v1/workspaces/${customer.id}/billing/usage`)).status
    ).toBe(403);
    expect(
      (await call(`/v1/workspaces/${customer.id}/billing/subscription`)).status
    ).toBe(403);
    const overview = await call(`/v1/me/overview/${customer.id}`);
    expect(overview.status).toBe(200);
    expect(await overview.json()).toMatchObject({
      subscription: { plan: "AGENCY", status: "unfunded", paid: false },
      setup: { outstandingAction: null },
      usage: { apiRequestsPerMonth: null, monthlyPosts: 0 },
    });
  });

  it("returns a secret only at invitation creation and fails closed without recipient verification", async () => {
    const agency = (await (
      await call("/v1/agencies", "POST", { name: "Invitation HTTP studio" })
    ).json()) as { id: string };
    const path = `/v1/agencies/${agency.id}/customer-invitations`;
    const created = await call(path, "POST", {
      email: "client@example.test",
      role: "approver",
      scope: "all",
      workspaceIds: [],
    });
    expect(created.status).toBe(200);
    const invitation = (await created.json()) as {
      token: string;
      invitation: { id: string };
    };
    expect(invitation.token).toMatch(invitationTokenPattern);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.job?.payload._tag).toBe("DeliverMessage");
    const listed = await (await call(path)).json();
    expect(JSON.stringify(listed)).not.toContain(invitation.token);
    expect(JSON.stringify(listed)).not.toContain("tokenHash");
    const accepted = await call(
      "/v1/agencies/customer-invitations/accept",
      "POST",
      { token: invitation.token }
    );
    expect(accepted.status).toBe(409);
    expect(await accepted.json()).toMatchObject({
      error: { message: "Recipient verification is not configured" },
    });
    expect(
      (await call(`${path}/${invitation.invitation.id}`, "DELETE")).status
    ).toBe(200);
  });
});
