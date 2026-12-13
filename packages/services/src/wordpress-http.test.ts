import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { unknownReply } from "../test/support/fake-cms-http";
import { makeWordPressDestination } from "./wordpress-articles";
import { normalizeWordPressSiteUrl, WordPressHttp } from "./wordpress-http";

const https = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("node:https", () => https);
afterEach(() => {
  vi.restoreAllMocks();
  https.request.mockReset();
});
const input = {
  siteUrl: "https://editorial.example.com/blog",
  siteId: null,
  authorization: "Basic private-credential",
  path: "posts",
  method: "POST" as const,
  body: { title: "Selected" },
};
const send = () =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* (yield* WordPressHttp).request(input);
    }).pipe(Effect.provide(WordPressHttp.layer))
  );

describe("WordPress outbound request policy", () => {
  it.each([
    "create",
    "update",
  ] as const)("stops %s if access changed before the write", async (operation) => {
    const request = vi.fn(() => Effect.die("Unexpected request"));
    const destination = makeWordPressDestination({
      selfHostedAvailable: true,
      request,
    });
    const result = await Effect.runPromise(
      destination
        .publish({
          operation,
          remoteId: operation === "update" ? "101" : null,
          remoteLiveId: null,
          connection: {
            provider: "wordpress_self_hosted",
            siteUrl: input.siteUrl,
            siteId: null,
            settings: {},
            credential: input.authorization,
          },
          content: {
            title: "Selected",
            summary: undefined,
            document: { version: 1, blocks: [] },
            html: "",
            resolveAsset: () => undefined,
            featuredImage: null,
          },
          options: { status: "publish" },
          checkpoint: () => Effect.void,
          beforeWrite: Effect.fail(unknownReply()),
        })
        .pipe(Effect.result)
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "unknown" },
    });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    "http://example.com",
    "https://localhost",
    "https://127.0.0.1",
    "https://2130706433",
    "https://[::1]",
    "https://user:pass@example.com",
    "https://example.com:8443",
    "https://example.local",
    "https://example.com/?token=secret",
    "https://example.com/#fragment",
    "https://example.com/wp-json/wp/v2",
  ])("rejects an unsafe or ambiguous site URL: %s", (url) => {
    expect(() => normalizeWordPressSiteUrl(url)).toThrow();
  });

  it("pins the public address and verifies TLS against the original hostname without forwarding redirects", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] })
    );
    let requestBody: string | undefined;
    https.request.mockImplementation(
      (
        options: Record<string, unknown>,
        callback: (response: PassThrough) => void
      ) => {
        expect(options).toMatchObject({
          hostname: "93.184.216.34",
          servername: "editorial.example.com",
          rejectUnauthorized: true,
          agent: false,
          port: 443,
          path: "/blog/wp-json/wp/v2/posts",
          method: "POST",
          headers: {
            host: "editorial.example.com",
            authorization: "Basic private-credential",
          },
        });
        const request = Object.assign(new EventEmitter(), {
          end: (body: string) => {
            requestBody = body;
            const response = Object.assign(new PassThrough(), {
              statusCode: 201,
            });
            callback(response);
            queueMicrotask(() =>
              response.end(JSON.stringify({ id: 100, status: "publish" }))
            );
          },
        });
        return request;
      }
    );
    expect(await send()).toEqual({ id: 100, status: "publish" });
    expect(JSON.parse(requestBody!)).toEqual({ title: "Selected" });
    expect(https.request).toHaveBeenCalledTimes(1);
  });

  it.each([
    "127.0.0.1",
    "10.0.0.4",
    "169.254.169.254",
    "100.64.0.1",
    "172.31.0.1",
    "192.168.0.1",
    "198.18.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "192.0.2.1",
  ])("rejects private/reserved DNS answers before transmitting credentials: %s", async (address) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ Status: 0, Answer: [{ type: 1, data: address }] })
    );
    await expect(send()).rejects.toMatchObject({ outcome: "rejected" });
    expect(https.request).not.toHaveBeenCalled();
  });

  it("rejects a mixed public/private DNS answer and never follows a site redirect", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({
          Status: 0,
          Answer: [
            { type: 1, data: "93.184.216.34" },
            { type: 1, data: "10.0.0.1" },
          ],
        })
      )
      .mockResolvedValue(
        Response.json({
          Status: 0,
          Answer: [{ type: 1, data: "93.184.216.34" }],
        })
      );
    await expect(send()).rejects.toMatchObject({ outcome: "rejected" });
    expect(https.request).not.toHaveBeenCalled();
    https.request.mockImplementation(
      (_options: unknown, callback: (response: PassThrough) => void) =>
        Object.assign(new EventEmitter(), {
          end: () => {
            const response = Object.assign(new PassThrough(), {
              statusCode: 302,
            });
            callback(response);
            response.end();
          },
        })
    );
    await expect(send()).rejects.toMatchObject({ outcome: "unknown" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(https.request).toHaveBeenCalledTimes(1);
  });
});
