import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { Webhook } from "svix";
import { completionServer } from "./post-completed.mjs";

test("verifies raw bytes and retains one receipt per completion across retries, replay and restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "completion-"));
  after(() => rm(dir, { recursive: true, force: true }));
  const database = join(dir, "events.sqlite");
  const workspaceId = "workspace_fixture";
  const secret = "whsec_" + randomBytes(32).toString("base64");
  const signer = new Webhook(secret);
  const event = {
    id: "evt_fixture",
    workspaceId,
    version: 1,
    type: "post.completed",
    occurredAt: new Date().toISOString(),
    data: {
      postId: "post_fixture",
      revisionId: "post_revision_fixture",
      status: "published",
      published: 1,
      failed: 0,
    },
  };
  const payload = JSON.stringify(event);
  const report = JSON.stringify({
    ...event,
    id: "evt_report",
    type: "analytics.completed",
    data: {
      connectionId: "connection_fixture",
      windowDays: 7,
      since: "2026-01-01",
      until: "2026-01-08",
    },
  });
  for (const attempt of [1, 2, 3]) {
    const server = completionServer({
      workspaceId,
      secret,
      database,
      analytics: attempt > 1,
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = "http://127.0.0.1:" + server.address().port + "/events";
    const send = async (body, signed = body, at = new Date()) => {
      const id = "msg_" + attempt;
      const response = await fetch(url, {
        method: "POST",
        body,
        headers: {
          "svix-id": id,
          "svix-timestamp": String(Math.floor(at.getTime() / 1000)),
          "svix-signature": signer.sign(id, at, signed),
        },
      });
      return response.status;
    };
    try {
      assert.equal(await send(report), attempt > 1 ? 204 : 422);
      assert.equal(
        await send(JSON.stringify({ ...event, type: "unknown" })),
        422
      );
      assert.equal(await send(payload + " ", payload), 400);
      assert.equal(await send(payload, payload, new Date(0)), 400);
      assert.equal(
        await send(JSON.stringify({ ...event, workspaceId: "another" })),
        403
      );
      assert.equal(await send(JSON.stringify({ ...event, version: 2 })), 422);
      assert.deepEqual(
        await Promise.all([send(payload), send(payload)]),
        [204, 204]
      );
    } finally {
      server.close();
      await once(server, "close");
    }
  }
  const db = new DatabaseSync(database);
  try {
    const rows = db
      .prepare("SELECT payload FROM completions ORDER BY event_id")
      .all();
    assert.deepEqual(
      rows.map((row) => row.payload),
      [payload, report]
    );
  } finally {
    db.close();
  }
});
