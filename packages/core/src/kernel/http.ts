/**
 * Cloudflare Workers (`workerd`) rejects `redirect: "manual"` with a TypeError
 * ("must be one of 'follow' or 'manual'"). Using `redirect: "manual"` and
 * failing closed on 3xx responses preserves the exact no-redirect guarantee
 * across both Node.js and Cloudflare Workers.
 */
export async function fetchNoRedirect(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const response = await fetch(input, { ...init, redirect: "manual" });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new TypeError(`Unexpected HTTP redirect (${response.status})`);
  }
  return response;
}
