import { createHash } from "node:crypto";
import { IdentityService } from "@delulu/services";
import { installMetaPixel } from "@delulu/services/private-meta-advertising";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { expect, it, vi } from "vitest";
import { signal, subjects } from "./advertising-fixture";
import { account, metaFixture } from "./meta-advertising-fixture";

const context = metaFixture();
const { base, call, managedAccount } = context;
const pixel = { id: "777", name: "Studio web", is_unavailable: false };
const pixelPage = { data: [pixel] };
it("lists only active pixels from the selected Meta account with a sealed cursor", async () => {
  const { previous, queue, both, writable, send } = await managedAccount();
  const selection = { accountId: account.id, grantId: previous };
  expect((await call("pixels", selection, "stranger")).status).toBe(403);
  queue(both, writable, {
    data: [
      { ...pixel, access_token: "private-secret" },
      { ...pixel, id: "888", is_unavailable: true },
    ],
    paging: {
      next: "https://example.test/private",
      cursors: { after: "private-after" },
    },
  });
  const first = await call("pixels", selection);
  expect(first.status).toBe(200);
  const result = (await first.json()) as { nextCursor: string };
  expect(result).toMatchObject({
    accountId: account.id,
    pixels: [{ id: "777", name: "Studio web" }],
    nextCursor: expect.any(String),
  });
  expect(JSON.stringify(result)).not.toContain("private");
  const lookup = new URL(String(send.mock.calls.at(-1)?.[0]));
  expect(lookup.pathname).toBe("/v25.0/act_42/adspixels");
  expect(lookup.searchParams.get("fields")).toBe("id,name,is_unavailable");
  const continuation = { ...selection, cursor: result.nextCursor };
  expect(
    (
      await call("report", {
        ...continuation,
        level: "account",
        since: "2026-01-01",
        until: "2026-01-02",
      })
    ).status
  ).toBe(422);
  queue(both, writable, { data: [] });
  expect(await (await call("pixels", continuation)).json()).toMatchObject({
    pixels: [],
    nextCursor: null,
  });
  const last = new URL(String(send.mock.calls.at(-1)?.[0]));
  expect(last.origin).toBe("https://graph.facebook.com");
  expect(last.searchParams.get("after")).toBe("private-after");
  queue(both, writable, { data: [pixel, pixel] });
  expect((await call("pixels", selection)).status).toBe(422);
  await call("disconnect", selection);
});

const system = {
  data: {
    app_id: "123",
    user_id: "88",
    type: "SYSTEM USER",
    expires_at: 0,
    is_valid: true,
    scopes: ["ads_management"],
  },
};
const submit = "conversions/submit";
async function pixelFixture() {
  const fixture = await managedAccount();
  const { previous, queue, both, writable } = fixture;
  const selection = { accountId: account.id, grantId: previous };
  const install = (revision?: string) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const user = yield* (yield* IdentityService).resolve({
          sub: subjects.owner,
        });
        return yield* installMetaPixel(
          {
            workspaceId: context.workspaceId,
            auth: {
              userId: user.user.id,
              credential: "session",
              scopes: "full",
            },
          },
          selection,
          {
            pixelId: pixel.id,
            origin: "https://shop.example.com",
            partnerAgent: "fixture",
            token: Redacted.make("private-system"),
          },
          revision
        );
      }).pipe(Effect.provide(base))
    );
  const authorize = () => queue(both, writable, pixelPage, system, pixel);
  authorize();
  const link = await install();
  const key = { ...link, eventId: crypto.randomUUID() };
  const event = {
    ...key,
    eventName: "Purchase",
    action: "SEND_TEST_EVENT",
    testEventCode: "TEST123",
    email: "  Customer@Example.com ",
    sourceUrl: "https://shop.example.com/thanks",
    userAgent: "Browser/1.0",
    adUserData: "granted",
    adPersonalization: "granted",
    occurredAt: Date.now() - 5000,
    value: 24.5,
    currency: "USD",
  };
  return { ...fixture, link, key, event, install, authorize, selection };
}

it("binds a customer pixel, hashes the email, and recovers the receipt without disclosing the event", async () => {
  const { event, key, selection, link, authorize, send, queue } =
    await pixelFixture();
  expect(await (await call("pixels/status", selection)).json()).toEqual(link);
  expect((await call(submit, event, "stranger")).status).toBe(403);
  authorize();
  queue({ events_received: 1, fbtrace_id: "private" });
  const response = await call(submit, event);
  expect(response.status).toBe(200);
  const receipt = await response.json();
  expect(receipt).toMatchObject({
    ...key,
    phase: "accepted",
    attempts: 1,
    test: true,
  });
  const [url, init] = send.mock.calls.at(-1)!;
  expect(String(url)).toBe("https://graph.facebook.com/v25.0/777/events");
  expect(new Headers(init?.headers).get("authorization")).toBe(
    "Bearer private-system"
  );
  const body = new URLSearchParams(String(init?.body));
  expect(body.get("partner_agent")).toBe("fixture");
  expect(body.get("test_event_code")).toBe("TEST123");
  const hash = createHash("sha256")
    .update("customer@example.com")
    .digest("hex");
  expect(JSON.parse(body.get("data")!)).toEqual([
    {
      event_id: key.eventId,
      event_name: "Purchase",
      event_time: Math.floor(event.occurredAt / 1000),
      action_source: "website",
      event_source_url: event.sourceUrl,
      user_data: { em: [hash], client_user_agent: event.userAgent },
      custom_data: { value: event.value, currency: event.currency },
    },
  ]);
  const count = send.mock.calls.length;
  expect(await (await call(submit, event)).json()).toEqual(receipt);
  expect(await (await call("conversions/status", key)).json()).toEqual(receipt);
  expect((await call(submit, { ...event, value: 11 })).status).toBe(409);
  expect(send).toHaveBeenCalledTimes(count);
  const evidence = await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql`SELECT to_jsonb(c) as record FROM meta_ad_conversions c WHERE event_id=${key.eventId}`;
    }).pipe(Effect.provide(base))
  );
  expect(evidence).toHaveLength(1);
  for (const value of [
    "Customer",
    hash,
    event.testEventCode,
    event.sourceUrl,
    event.userAgent,
    "private",
  ]) {
    expect(JSON.stringify([receipt, evidence])).not.toContain(value);
  }
  await call("disconnect", selection);
});

it("allows one sender and never replays missing or malformed acknowledgements", async () => {
  const { event, key, selection, link, authorize, send, queue } =
    await pixelFixture();
  const started = signal();
  const release = signal();
  authorize();
  send.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    throw new Error("lost acknowledgement");
  });
  const pending = call(submit, event);
  await Promise.race([
    started.promise,
    pending.then(() => {
      throw new Error("event failed before send");
    }),
  ]);
  const count = send.mock.calls.length;
  try {
    expect(await (await call(submit, event)).json()).toMatchObject({
      phase: "sending",
      attempts: 1,
    });
  } finally {
    release.resolve();
  }
  const uncertain = await (await pending).json();
  expect(uncertain).toMatchObject({ phase: "uncertain", attempts: 1 });
  expect(await (await call(submit, event)).json()).toEqual(uncertain);
  expect(send).toHaveBeenCalledTimes(count);
  authorize();
  queue({ events_received: 0 });
  const second = { ...event, eventId: crypto.randomUUID() };
  expect(await (await call(submit, second)).json()).toMatchObject({
    phase: "uncertain",
  });
  const page = (await (
    await call("conversions/history", { ...link, limit: 1 })
  ).json()) as { nextCursor: string };
  expect(page).toMatchObject({
    events: [{ eventId: second.eventId }],
    nextCursor: expect.any(String),
  });
  expect(
    await (
      await call("conversions/history", { ...link, cursor: page.nextCursor })
    ).json()
  ).toEqual({ events: [uncertain], nextCursor: null });
  expect((await call("conversions/status", key, "stranger")).status).toBe(403);
  await call("disconnect", selection);
});

it("requires consent, a recent event, the registered origin and current management and system permissions", async () => {
  const { event, selection, send, queue, both, viewer, writable } =
    await pixelFixture();
  const count = send.mock.calls.length;
  for (const patch of [
    { adUserData: "denied" },
    { adPersonalization: "denied" },
    { action: "SUBMIT_CONVERSION" },
    { userAgent: "bad\nagent" },
  ]) {
    expect((await call(submit, { ...event, ...patch })).status).toBe(400);
  }
  for (const patch of [
    { currency: "EUR" },
    { occurredAt: Date.now() + 60_000 },
    { occurredAt: Date.now() - 7 * 86_400_000 },
    ...[
      "https://other.example.com/",
      "https://user@shop.example.com/",
      "https://shop.example.com/?secret",
      "https://shop.example.com/#private",
    ].map((sourceUrl) => ({ sourceUrl })),
  ]) {
    expect((await call(submit, { ...event, ...patch })).status).toBe(422);
  }
  expect(send).toHaveBeenCalledTimes(count);
  queue(both, viewer);
  expect((await call(submit, event)).status).toBe(403);
  queue(both, writable, { data: [] });
  expect((await call(submit, event)).status).toBe(403);
  for (const patch of [
    { app_id: "456" },
    { expires_at: 1 },
    { scopes: ["ads_read"] },
  ]) {
    queue(both, writable, pixelPage, { data: { ...system.data, ...patch } });
    expect((await call(submit, event)).status).toBe(403);
  }
  queue(both, writable, pixelPage, system, { ...pixel, is_unavailable: true });
  expect((await call(submit, event)).status).toBe(403);
  expect(send.mock.calls.some(([url]) => String(url).endsWith("/events"))).toBe(
    false
  );
  await call("disconnect", selection);
});

it("retries only explicit rejections and prevents a replacement or revoked pixel from reusing an event", async () => {
  const { event, link, selection, authorize, send, queue, install } =
    await pixelFixture();
  const { testEventCode, ...rest } = event;
  const live = { ...rest, action: "SUBMIT_CONVERSION" };
  authorize();
  send.mockResolvedValueOnce(new Response(null, { status: 400 }));
  expect(await (await call(submit, live)).json()).toMatchObject({
    phase: "rejected",
    attempts: 1,
    test: false,
  });
  expect(String(send.mock.calls.at(-1)?.[1]?.body)).not.toContain(
    testEventCode
  );
  authorize();
  queue({ events_received: 1 });
  expect(await (await call(submit, live)).json()).toMatchObject({
    phase: "accepted",
    attempts: 2,
  });
  authorize();
  const next = await install(link.pixelRevision);
  expect(await (await call("pixels/revoke", link)).json()).toEqual({
    revoked: false,
  });
  expect((await call(submit, live)).status).toBe(409);
  expect((await call(submit, { ...live, ...next })).status).toBe(409);
  expect(await (await call("pixels/revoke", next)).json()).toEqual({
    revoked: true,
  });
  expect(await (await call("pixels/status", selection)).json()).toBeNull();
  expect(
    (await call(submit, { ...live, ...next, eventId: crypto.randomUUID() }))
      .status
  ).toBe(409);
  await call("disconnect", selection);
});

it("erases the separate credential on retirement of the owning grant", async () => {
  const { link } = await pixelFixture();
  const rows = await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE meta_ad_grants SET encrypted_token=NULL WHERE id=${link.grantId}`;
      return yield* sql`SELECT pixel_id,pixel_revision,encrypted_pixel FROM meta_ad_accounts WHERE grant_id=${link.grantId}`;
    }).pipe(Effect.provide(base))
  );
  expect(rows).toEqual([
    { pixelId: null, pixelRevision: null, encryptedPixel: null },
  ]);
});

it("stops before sending when a pixel is revoked during the last provider check", async () => {
  const { event, link, selection, queue, both, writable, send } =
    await pixelFixture();
  queue(both, writable, pixelPage, system);
  send.mockImplementationOnce(async () => {
    const revoked = await call("pixels/revoke", link);
    if (!revoked.ok) {
      throw new Error("revoke failed");
    }
    return Response.json(pixel);
  });
  expect((await call(submit, event)).status).toBe(409);
  expect(send.mock.calls.some(([url]) => String(url).endsWith("/events"))).toBe(
    false
  );
  await call("disconnect", selection);
});
