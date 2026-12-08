import assert from "node:assert/strict";
import { test } from "node:test";
import { transcribe } from "./transcribe.mjs";

const config = {
  endpoint: "https://example.lambda-url.us-east-1.on.aws/",
  token: "session-secret",
};

test("sends a link with authentication and returns the original transcript", async () => {
  const result = await transcribe("https://www.instagram.com/reel/abc/", {
    ...config,
    fetcher: async (url, options) => {
      assert.equal(url.href, config.endpoint);
      assert.equal(options.headers.Authorization, "Bearer session-secret");
      assert.deepEqual(JSON.parse(options.body), {
        url: "https://www.instagram.com/reel/abc/",
      });
      assert.equal(options.redirect, "error");
      return Response.json({
        text: "Original spoken words",
        language: "english",
        cached: false,
      });
    },
  });
  assert.equal(result.text, "Original spoken words");
});

test("missing configuration and untrusted endpoints never send credentials", async () => {
  for (const settings of [
    { endpoint: "", token: "" },
    { ...config, endpoint: "http://example.com" },
    { ...config, endpoint: "https://example.com" },
  ]) {
    await assert.rejects(
      transcribe("link", {
        ...settings,
        fetcher: () => assert.fail("must not fetch"),
      })
    );
  }
});

test("reports expired sessions, quota, access blocks, and timeouts without retrying", async () => {
  for (const status of [401, 402, 413, 422, 504]) {
    let calls = 0;
    await assert.rejects(
      transcribe("link", {
        ...config,
        fetcher: async () => {
          calls++;
          return new Response("upstream secret", { status });
        },
      }),
      (error) => !error.message.includes("secret")
    );
    assert.equal(calls, 1);
  }
});
