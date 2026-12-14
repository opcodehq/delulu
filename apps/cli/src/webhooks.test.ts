import { once } from "node:events";
import { createServer } from "node:http";
import { expect, it } from "vitest";
import { withCliApi } from "./cli-fixture.js";

it("pages through deliveries and requires explicit confirmation for one replay", async () => {
  const base = "/v1/workspaces/ws/webhooks/post.completed/events";
  const calls: string[] = [];
  const eventId = "evt_job_a";
  const attemptId = "atmpt_1srOrx2ZWZBpBUvZwXKQmoEYga2";
  const timestamp = "2026-12-12T12:00:00Z";
  const bodies: string[] = [];
  await withCliApi(
    async (req, res) => {
      calls.push(req.method + " " + req.url);
      res.setHeader("content-type", "application/json");
      if (req.method === "GET" && req.url === base + "?cursor=page%2B2") {
        res.end(
          JSON.stringify({
            data: [{ id: eventId, type: "post.completed", timestamp }],
            nextCursor: "last",
          })
        );
      } else if (
        req.method === "GET" &&
        req.url === base + "/" + eventId + "/attempts"
      ) {
        res.end(JSON.stringify({ data: [], nextCursor: null }));
      } else if (
        req.method === "POST" &&
        req.url === base + "/" + eventId + "/replay"
      ) {
        let body = "";
        for await (const part of req) {
          body += part;
        }
        bodies.push(body);
        res.end(JSON.stringify({ accepted: true, eventId, attemptId }));
      } else {
        res.writeHead(404).end();
      }
    },
    async (invoke) => {
      const run = async (cmd: string, ...args: string[]) =>
        JSON.parse(
          (await invoke("webhooks", cmd, "post.completed", ...args)).stdout
        ).data;
      expect(await run("events", "--cursor", "page+2")).toMatchObject({
        data: [{ id: eventId }],
        nextCursor: "last",
      });
      expect(await run("attempts", eventId)).toEqual({
        data: [],
        nextCursor: null,
      });
      await expect(run("replay", eventId, attemptId)).rejects.toThrow("--yes");
      await expect(
        run("replay", "../bad", attemptId, "--yes")
      ).rejects.toThrow();
      expect(await run("replay", eventId, attemptId, "--yes")).toEqual({
        accepted: true,
        eventId,
        attemptId,
      });
      expect(calls).toEqual([
        "GET " + base + "?cursor=page%2B2",
        "GET " + base + "/" + eventId + "/attempts",
        "POST " + base + "/" + eventId + "/replay",
      ]);
      expect(bodies.map((body) => JSON.parse(body))).toEqual([{ attemptId }]);
    }
  );
}, 15_000);

it("requests only the selected webhook or review grants without expanding normal login", async () => {
  const scopes: (string | null)[] = [];
  const oauth = createServer(async (req, res) => {
    if (
      req.method === "GET" &&
      req.url === "/.well-known/oauth-authorization-server"
    ) {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          device_authorization_endpoint:
            "http://127.0.0.1:" + req.socket.localPort + "/device",
        })
      );
      return;
    }
    if (req.method === "POST" && req.url === "/device") {
      let body = "";
      for await (const part of req) {
        body += part;
      }
      scopes.push(new URLSearchParams(body).get("scope"));
      // Stop at the authorization boundary before a browser can open.
      res.writeHead(403).end();
      return;
    }
    res.writeHead(404).end();
  });
  oauth.listen(0, "127.0.0.1");
  try {
    await once(oauth, "listening");
    const address = oauth.address();
    if (!address || typeof address === "string") {
      throw new Error("Missing OAuth listener");
    }
    const issuer = "http://127.0.0.1:" + address.port;
    await withCliApi(
      (_req, res) => res.writeHead(404).end(),
      async (run) => {
        for (const args of [
          [],
          ["--webhooks-only", "read"],
          ["--webhooks-only", "replay"],
          ["--reviews-only", "read"],
          ["--reviews-only", "decide"],
        ]) {
          await expect(
            run("login", "--issuer", issuer, ...args)
          ).rejects.toThrow("Could not start device login: 403");
        }
        await expect(
          run(
            "login",
            "--issuer",
            issuer,
            "--reviews-only",
            "read",
            "--webhooks-only",
            "read"
          )
        ).rejects.toMatchObject({ code: 2 });
        expect(scopes).toHaveLength(5);
        expect(scopes[0]).not.toContain("reviews:");
        expect(scopes[0]).toContain("posts:read");
        expect(scopes[0]).not.toContain("webhooks:");
        expect(scopes.slice(1)).toEqual([
          "webhooks:read",
          "webhooks:read webhooks:write",
          "posts:read reviews:read",
          "posts:read reviews:read reviews:write",
        ]);
      }
    );
  } finally {
    oauth.close();
  }
}, 10_000);
