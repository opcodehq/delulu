import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "./index.mjs";

const media = "https://video.cdninstagram.com/video.mp4?signature=test";
const event = { url: "https://www.instagram.com/reel/abc123/?igsh=test" };

test("resolves a canonical public link without downloading or using a shell", async () => {
  const result = await resolve(event, async (binary, args, options) => {
    assert.equal(binary, "/usr/local/bin/yt-dlp");
    assert.equal(args.at(-1), "https://www.instagram.com/reel/abc123/");
    assert.ok(args.includes("--skip-download"));
    assert.equal(options.timeout, 40_000);
    return {
      stdout: JSON.stringify({ url: media, duration: 35, protocol: "https" }),
    };
  });
  assert.deepEqual(result, { videoUrl: media });
});

test("rejects unsupported links before spawning", async () => {
  for (const url of [
    "http://www.instagram.com/reel/abc/",
    "https://instagram.com.attacker.test/reel/abc/",
    "https://www.instagram.com/stories/user/123/",
    "https://user:secret@www.instagram.com/reel/abc/",
    "--exec=touch /tmp/file",
  ]) {
    const result = await resolve({ url }, () => assert.fail("must not spawn"));
    assert.equal(result.statusCode, 400);
  }
});

test("reports gated videos without exposing upstream output", async () => {
  const result = await resolve(event, async () => {
    throw { stderr: "Login required secret-cookie-value" };
  });
  assert.equal(result.statusCode, 422);
  assert.ok(!result.error.includes("secret-cookie"));
});

test("bounds execution and reports timeouts", async () => {
  const result = await resolve(event, async () => {
    throw { killed: true };
  });
  assert.equal(result.statusCode, 504);
});

test("rejects oversized, multi-item, manifest, and non-CDN media", async () => {
  for (const [metadata, status] of [
    [{ url: media, duration: 601 }, 413],
    [{ url: media, filesize: 25 * 1024 * 1024 }, 413],
    [{ entries: [{ url: media }] }, 422],
    [{ url: "https://127.0.0.1/video.mp4" }, 422],
    [{ url: "https://cdninstagram.com.attacker.test/video.mp4" }, 422],
    [{ url: media, protocol: "m3u8_native" }, 422],
  ]) {
    const result = await resolve(event, async () => ({
      stdout: JSON.stringify(metadata),
    }));
    assert.equal(result.statusCode, status);
  }
});

test("malformed extractor output returns a safe failure", async () => {
  const result = await resolve(event, async () => ({ stdout: "not-json" }));
  assert.equal(result.statusCode, 502);
});
