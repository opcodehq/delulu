// biome-ignore-all lint/suspicious/noExplicitAny: loosely typed JSON from other processes
// biome-ignore-all lint/style/noExportedImports: one import for tests
import { type APIRequestContext, test as base, expect } from "@playwright/test";
import type { Content } from "../../../shared/content.ts";
import { WORKSPACE_HEADER } from "../../../shared/session.ts";
import { sessionToken, studio } from "../../../test/fake-session.ts";
import { deluluOrigin } from "../settings.ts";

/** Fails any test that logs an error or reaches outside the local servers. */
export const test = base.extend<{ owner: Owner }>({
  page: async ({ page }, use) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        !message.text().includes("Failed to load resource")
      ) {
        problems.push(message.text());
      }
    });
    page.on("request", (request) => {
      const { hostname, protocol } = new URL(request.url());
      if (protocol.startsWith("http") && hostname !== "127.0.0.1") {
        problems.push(`Outbound request to ${hostname}`);
      }
    });
    await use(page);
    expect(problems).toEqual([]);
  },
  owner: async ({ context }, use) => {
    await use(new Owner(context.request));
  },
});
export { expect };

/** Sets up records through the same API the page uses. */
export class Owner {
  private readonly request: APIRequestContext;
  private readonly headers = {
    authorization: `Bearer ${sessionToken("maya")}`,
    [WORKSPACE_HEADER]: studio,
  };
  constructor(request: APIRequestContext) {
    this.request = request;
  }
  async add(input: Partial<Content> & { title: string }): Promise<Content> {
    const response = await this.request.post("/api/content", {
      data: input,
      headers: this.headers,
    });
    expect(response.status()).toBe(201);
    return response.json();
  }
  async read(id: string): Promise<Content> {
    return (
      await this.request.get(`/api/content/${id}`, { headers: this.headers })
    ).json();
  }
  async agent(name: string) {
    const response = await this.request.post("/api/tokens", {
      data: { name },
      headers: this.headers,
    });
    const { token } = await response.json();
    return async (tool: string, args: object) => {
      const reply = await this.request.post("/mcp", {
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json, text/event-stream",
        },
        data: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: tool, arguments: args },
        },
      });
      const { result } = await reply.json();
      expect(result.isError, result.content[0].text).toBeFalsy();
      return JSON.parse(result.content[0].text);
    };
  }
}

export const delulu = async (change?: object) => {
  const response = await fetch(`${deluluOrigin}/__test`, {
    method: "POST",
    body: JSON.stringify(change ?? {}),
  });
  return (await response.json()) as { posts: any[]; creates: number };
};
