import { BrandPresentation, BrandUrl } from "@delulu/core/domain/brand";
import { resolveDomainPage } from "@delulu/services/private-brand-domains";
import { Effect, Schema } from "effect";
import { makePgLayer } from "./base-layer";
import { domainRegistry } from "./brand-registry";
import { welcomePage } from "./brand-welcome";
import type { Env } from "./env";

const headers = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src https:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};
const missing = () => new Response("Page not found", { status: 404, headers });
const unavailable = () =>
  new Response("Page temporarily unavailable", { status: 503, headers });
const loginPath = /^\/sign-in\/[a-f0-9]{64}$/;

// This public link identifies a snapshot. It never authorizes a session.
async function snapshotPath(ids: readonly (string | number)[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(ids));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return (
    "/sign-in/" +
    Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0")
    ).join("")
  );
}

export async function serveBrandDomain(
  request: Request,
  env: Pick<Env, "APP_BASE_URL" | "BRAND_DOMAIN_RECHECKS">,
  pg: ReturnType<typeof makePgLayer>
) {
  const url = new URL(request.url);
  const host = request.headers.get("host");
  if (
    url.protocol !== "https:" ||
    url.port ||
    (host !== null && host.toLowerCase() !== url.hostname) ||
    request.headers.has("forwarded") ||
    request.headers.has("x-forwarded-host") ||
    url.search ||
    (url.pathname !== "/" && !loginPath.test(url.pathname))
  ) {
    return missing();
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, {
      status: 405,
      headers: { ...headers, allow: "GET, HEAD" },
    });
  }
  const app = env.APP_BASE_URL;
  if (!(env.BRAND_DOMAIN_RECHECKS && app && Schema.is(BrandUrl)(app))) {
    return unavailable();
  }
  const origin = new URL(app);
  if (origin.href !== origin.origin + "/" || origin.hostname === url.hostname) {
    return unavailable();
  }
  try {
    const policy = await Effect.runPromise(
      domainRegistry(env.BRAND_DOMAIN_RECHECKS)
    );
    if (!policy.hostnameIds.has(url.hostname)) {
      return missing();
    }
    const page = await Effect.runPromise(
      resolveDomainPage(url.hostname, policy).pipe(Effect.provide(pg))
    );
    if (!page) {
      return missing();
    }
    const brand = Schema.decodeUnknownSync(BrandPresentation)(page.brand);
    const signIn = await snapshotPath([
      url.hostname,
      page.claimId,
      brand.id,
      brand.publicSlug,
      brand.revision,
    ]);
    if (url.pathname !== "/") {
      if (url.pathname !== signIn) {
        return missing();
      }
      return new Response(null, {
        status: 303,
        headers: {
          ...headers,
          location: origin.origin + "/b/" + brand.publicSlug + "/sign-in",
        },
      });
    }
    return new Response(
      request.method === "HEAD" ? null : welcomePage(brand, signIn),
      { headers: { ...headers, "content-type": "text/html; charset=utf-8" } }
    );
  } catch {
    return unavailable();
  }
}

// A dedicated Worker route keeps unknown customer hosts out of the API,
// internal jobs and auth middleware. Never reconstruct the URL from headers.
export default {
  fetch(request: Request, env: Env) {
    if (
      !(env.HYPERDRIVE?.connectionString || env.DATABASE_URL) ||
      env.API_MAINTENANCE === "true"
    ) {
      return unavailable();
    }
    return serveBrandDomain(request, env, makePgLayer(env));
  },
};
