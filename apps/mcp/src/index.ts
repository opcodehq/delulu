#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";
import { createSseServer } from "./sse.js";

const apiUrl = process.env.DELULU_API_URL || "https://api.delulu.social";
const apiKey = process.env.DELULU_API_KEY;

if (!apiKey) {
  console.error("DELULU_API_KEY environment variable is required");
  process.exit(1);
}

const transport = process.argv.includes("--sse") ? "sse" : "stdio";

if (transport === "stdio") {
  const stdioTransport = new StdioServerTransport();
  await createServer(apiUrl, apiKey).connect(stdioTransport);
} else {
  const port = Number(process.env.PORT) || 3100;

  createSseServer(apiUrl, apiKey).listen(port, "127.0.0.1", () => {
    console.error(`Delulu MCP server (SSE) listening on 127.0.0.1:${port}`);
  });
}
