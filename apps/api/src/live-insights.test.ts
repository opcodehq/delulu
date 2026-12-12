import { Effect, Schema } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { fetchInsightsJson } from "./live-insights";

const metrics = Schema.Struct({ count: Schema.Number });
const url = new URL("https://graph.instagram.com/v24.0/123/insights");
const token = "sensitive";
const load = (destination = url) =>
  fetchInsightsJson(metrics, destination, token).pipe(
    Effect.result,
    Effect.runPromise
  );
afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps credentials out of URLs and refuses other origins and redirects", async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ count: 0 }));
  vi.stubGlobal("fetch", request);
  expect(await load()).toMatchObject({ success: { count: 0 } });
  expect(String(request.mock.calls[0]?.[0])).not.toContain(token);
  expect(request.mock.calls[0]?.[1]).toMatchObject({
    headers: { Authorization: "Bearer " + token },
    redirect: "error",
  });
  expect(await load(new URL("https://other.example"))).toMatchObject({
    failure: { retryable: false },
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it("never returns upstream content or transport exceptions in analytics errors", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(token, { status: 403 }))
    .mockResolvedValueOnce(new Response(token, { status: 429 }))
    .mockResolvedValueOnce(new Response(token))
    .mockResolvedValueOnce(Response.json({ count: token }))
    .mockRejectedValueOnce(new Error(token));
  vi.stubGlobal("fetch", request);
  for (const retryable of [false, true, false, false, true]) {
    const result = await load();
    expect(result).toMatchObject({ _tag: "Failure", failure: { retryable } });
    if (result._tag === "Failure") {
      expect(result.failure.message).not.toContain(token);
    }
  }
});

it("allows cached fallback when the response stream fails after the headers", async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.error(new TypeError(token));
    },
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
  const result = await load();
  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { retryable: true },
  });
  if (result._tag === "Failure") {
    expect(result.failure.message).not.toContain(token);
  }
});
