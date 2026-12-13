import { makeTokenCipher } from "@delulu/core";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { ConnectionStore } from "../../services/connection-store";
import { blueskyAuth } from "./auth";
import { blueskyMetadata, BLUESKY_HOST as issuer } from "./constants";
import { blueskySignedState } from "./oauth";
import { openSession } from "./transport";

const did = "did:plc:abcdefghijklmnopqrstuvwx";
const pds = "https://test.us-east.host.bsky.network";
const origin = "https://api.example.com";
const handle = "writer.bsky.social";
function fixture() {
  vi.stubEnv("BLUESKY_API_ORIGIN", origin);
  const cache = new Map<string, string>();
  const temporaryStore = {
    get: async (key: string) => cache.get(key) ?? null,
    put: async (key: string, value: string) => {
      cache.set(key, value);
    },
    delete: async (key: string) => {
      cache.delete(key);
    },
  };
  const ctx = {
    temporaryStore,
    tokenCipher: makeTokenCipher("oauth-test-secret"),
    state: "signed-workspace",
  };
  const requests: Request[] = [];
  const forms: URLSearchParams[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      requests.push(req);
      const url = new URL(req.url);
      switch (decodeURIComponent(url.pathname)) {
        case "/.well-known/oauth-authorization-server":
          return Response.json({
            issuer,
            client_id_metadata_document_supported: true,
            authorization_endpoint: issuer + "/oauth/authorize",
            token_endpoint: issuer + "/oauth/token",
            pushed_authorization_request_endpoint: issuer + "/oauth/par",
            require_pushed_authorization_requests: true,
            authorization_response_iss_parameter_supported: true,
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            token_endpoint_auth_methods_supported: ["none"],
            code_challenge_methods_supported: ["S256"],
            dpop_signing_alg_values_supported: ["ES256"],
            scopes_supported: ["atproto"],
          });
        case "/.well-known/oauth-protected-resource":
          return Response.json({
            resource: url.origin,
            authorization_servers: [issuer],
          });
        case "/oauth/par":
          forms.push(new URLSearchParams(await req.text()));
          return Response.json(
            {
              request_uri: "urn:ietf:params:oauth:request_uri:test",
              expires_in: 90,
            },
            { status: 201 }
          );
        case "/oauth/token":
          forms.push(new URLSearchParams(await req.text()));
          return Response.json({
            sub: did,
            token_type: "DPoP",
            scope: blueskyMetadata().scope,
            access_token: "access" + forms.length,
            refresh_token: "refresh" + forms.length,
            expires_in: 3600,
          });
        case "/" + did:
          return Response.json({
            id: did,
            alsoKnownAs: ["at://" + handle],
            service: [
              {
                id: "#atproto_pds",
                type: "AtprotoPersonalDataServer",
                serviceEndpoint: pds,
              },
            ],
          });
        case "/xrpc/com.atproto.identity.resolveHandle":
          return Response.json({ did });
        case "/xrpc/com.atproto.repo.describeRepo":
          return Response.json({ did, handle });
        default:
          throw new Error("Unexpected request " + url.href);
      }
    }
  );
  return { ctx, requests, forms, cache };
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it("binds encrypted login state, PKCE and the same DPoP key to the refreshed account", async () => {
  const { ctx, requests, forms, cache } = fixture();
  const url = new URL(await blueskyAuth.getConnectUrl(ctx));
  expect(url.searchParams.get("request_uri")).toBeTruthy();
  const state = forms[0].get("state")!;
  expect(await blueskySignedState(ctx, state)).toBe(ctx.state);
  expect(await blueskySignedState(ctx, "unknown")).toBe("");
  expect([...cache.values()][0]).not.toContain(ctx.state);
  let raw = "";
  await blueskyAuth.handleCallback({
    ...ctx,
    state,
    code: "code",
    issuer,
    error: null,
    errorReason: null,
    userId: "user",
    upsert: async (input) => {
      expect(input.profileId).toBe(did);
      raw = input.accessToken;
      return { status: "created" };
    },
  });
  expect(await blueskySignedState(ctx, state)).toBe("");
  expect(forms[0].get("code_challenge")).toBe(
    Buffer.from(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(forms[1].get("code_verifier")!)
      )
    ).toString("base64url")
  );
  const stored = JSON.parse(raw);
  stored.session.tokenSet.expires_at = new Date(0).toISOString();
  raw = JSON.stringify(stored);
  const store = ConnectionStore.of({
    getSocialProviderWithDecryptedTokens: () =>
      Effect.succeed({
        _id: "connection",
        profileId: did,
        socialType: "BLUESKY",
        accessToken: raw,
      }),
    updateSocialProvider: ({ accessToken }) =>
      Effect.sync(() => {
        raw = accessToken!;
      }),
    withTokenRefreshLock: (_, run) => run,
  });
  const beforeRefresh = forms.length;
  await expect(
    Effect.runPromise(openSession(store, "wrong-connection", did, raw))
  ).rejects.toBeDefined();
  expect(forms).toHaveLength(beforeRefresh);
  const session = await Effect.runPromise(
    openSession(store, "connection", did, raw)
  );
  expect(forms[2].get("refresh_token")).toBe("refresh2");
  expect(JSON.parse(raw).session.tokenSet.refresh_token).toBe("refresh3");
  await session.fetchHandler("/xrpc/com.atproto.repo.describeRepo");
  expect(requests.at(-1)?.url).toBe(
    pds + "/xrpc/com.atproto.repo.describeRepo"
  );
  expect(requests.at(-1)?.headers.get("authorization")).toBe("DPoP access3");
  const keys = requests
    .filter((r) => r.headers.has("dpop"))
    .map(
      (r) =>
        JSON.parse(
          Buffer.from(
            r.headers.get("dpop")!.split(".")[0],
            "base64url"
          ).toString()
        ).jwk.x
    );
  expect(keys.length).toBeGreaterThanOrEqual(5);
  expect(new Set(keys).size).toBe(1);
  await expect(
    Effect.runPromise(openSession(store, "connection", did + "x", raw))
  ).rejects.toMatchObject({ code: "TOKEN_EXPIRED" });
});

it("consumes denied or mismatched issuer attempts without exchanging a code", async () => {
  const { ctx, forms } = fixture();
  await blueskyAuth.getConnectUrl(ctx);
  const state = forms[0].get("state")!;
  const upsert = vi.fn();
  await blueskyAuth.handleCallback({
    ...ctx,
    state,
    issuer: "https://other.example",
    code: "invalid",
    error: null,
    errorReason: null,
    userId: "user",
    upsert,
  });
  expect(forms).toHaveLength(1);
  expect(upsert).not.toHaveBeenCalled();
  expect(await blueskySignedState(ctx, state)).toBe("");
});
