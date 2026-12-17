import { apiUrl } from "../../mcp/config";

export async function GET() {
  const response = await fetch(
    `${apiUrl}/.well-known/oauth-authorization-server`,
    {
      headers: { accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    }
  ).catch(() => null);
  if (!response?.ok) {
    await response?.body?.cancel();
    return new Response(null, {
      status: response?.status ?? 503,
      headers: {
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
      },
    });
  }
  return new Response(response.body, {
    status: response.status,
    headers: {
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=3600",
      "content-type": "application/json",
    },
  });
}

export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, OPTIONS",
    },
  });
}
