import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { Webhook } from "svix";

export function completionServer({
  workspaceId,
  secret,
  database,
  analytics = false,
}) {
  if (!(workspaceId && secret)) {
    throw new Error(
      "Set DELULU_WORKSPACE_ID, DELULU_ENDPOINT_SECRET and DELULU_RECEIPT_DB"
    );
  }
  const webhook = new Webhook(secret);
  const db = new DatabaseSync(database);
  db.exec(`CREATE TABLE IF NOT EXISTS completions (
    workspace_id TEXT NOT NULL, event_id TEXT NOT NULL, payload TEXT NOT NULL,
    PRIMARY KEY (workspace_id, event_id)
  )`);
  const record = db.prepare(`INSERT INTO completions VALUES (?, ?, ?)
    ON CONFLICT (workspace_id, event_id) DO NOTHING`);

  const server = createServer(async (req, res) => {
    const finish = (status) => res.writeHead(status).end();
    if (req.method !== "POST" || req.url !== "/events") {
      return finish(404);
    }
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 65_536) {
          return finish(413);
        }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      let event;
      try {
        event = webhook.verify(body, req.headers);
      } catch {
        return finish(400);
      }
      if (event?.workspaceId !== workspaceId) {
        return finish(403);
      }
      if (
        (event.type !== "post.completed" &&
          !(analytics && event.type === "analytics.completed")) ||
        event.version !== 1 ||
        typeof event.id !== "string" ||
        !event.id
      ) {
        return finish(422);
      }
      // Acknowledge only after the application event ID is durable.
      record.run(workspaceId, event.id, body.toString("utf8"));
      return finish(204);
    } catch {
      return finish(503);
    }
  });
  server.on("close", () => db.close());
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  completionServer({
    workspaceId: process.env.DELULU_WORKSPACE_ID,
    secret: process.env.DELULU_ENDPOINT_SECRET,
    database: process.env.DELULU_RECEIPT_DB,
    analytics: process.env.DELULU_ACCEPT_ANALYTICS === "true",
  }).listen(8789, "127.0.0.1");
}
