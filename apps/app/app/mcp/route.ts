import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { z } from "zod";
import { DeluluApiClient } from "../../../mcp/src/api-client";
import { registerDeluluTools } from "../../../mcp/src/server";

import { apiUrl, resource } from "./config";

const claims = z.object({
  active: z.literal(true),
  sub: z.string().min(1),
  scopes: z.array(z.string()),
  workspaceId: z.string().min(1).nullable(),
  aud: z.literal(resource),
});

const validatedAuthInfo = async (request: Request, bearerToken?: string) => {
  if (!bearerToken || request.signal.aborted) {
    return;
  }
  try {
    const response = await fetch(`${apiUrl}/oauth/introspect`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: bearerToken }),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return;
    }
    const parsed = claims.safeParse(await response.json());
    if (!parsed.success || request.signal.aborted) {
      return;
    }
    return {
      token: bearerToken,
      clientId: "delulu-mcp",
      scopes: parsed.data.scopes,
      resource: new URL(resource),
      extra: { workspaceId: parsed.data.workspaceId, signal: request.signal },
    };
  } catch {
    return;
  }
};

const requestAuth = z.object({
  authInfo: z.object({
    token: z.string().min(1),
    scopes: z.array(z.string()),
    extra: z.object({
      workspaceId: claims.shape.workspaceId,
      signal: z.instanceof(AbortSignal),
    }),
  }),
});

const mcpHandler = createMcpHandler(
  (server) => {
    registerDeluluTools(server, (extra, scope) => {
      const auth = requestAuth.safeParse(extra);
      if (!auth.success) {
        throw new Error("Missing MCP OAuth grant");
      }
      const { authInfo } = auth.data;
      if (scope && !authInfo.scopes.includes(scope)) {
        throw new Error(`Missing required scope: ${scope}`);
      }
      return new DeluluApiClient(apiUrl, authInfo.token, {
        workspaceId: authInfo.extra.workspaceId,
        signal: AbortSignal.any([extra.signal, authInfo.extra.signal]),
      });
    });
  },
  {
    serverInfo: {
      name: "Delulu Social",
      version: "1.0.0",
    },
  },
  {
    basePath: "",
    disableSse: true,
  }
);

const handler = withMcpAuth(
  async (request) => {
    // Each hosted request gets a fresh transport. No session ID can be resumed.
    if (request.headers.has("Mcp-Session-Id")) {
      return Response.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32_001,
            message: "Session not found. Initialize without a session ID.",
          },
        },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    return mcpHandler(request);
  },
  validatedAuthInfo,
  {
    required: true,
    resourceMetadataPath: "/.well-known/oauth-protected-resource/mcp",
    resourceUrl: process.env.NEXT_PUBLIC_APP_URL,
  }
);

export { handler as DELETE, handler as GET, handler as POST };
