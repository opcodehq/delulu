import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CmsHttp, type CmsHttpRequest, normalizeShopDomain } from "./cms-http";

afterEach(() => vi.restoreAllMocks());
const token = "shpat_private-token-value";
const send = (input: CmsHttpRequest) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* (yield* CmsHttp).request(input);
    }).pipe(Effect.provide(CmsHttp.layer), Effect.result)
  );
const graphql: CmsHttpRequest = {
  url: "https://store.myshopify.com/admin/api/2026-10/graphql.json",
  method: "POST",
  headers: { "x-shopify-access-token": token },
  json: { query: "{ shop { name } }" },
};

describe("CMS provider transport", () => {
  it.each([
    "https://evil.example.com/admin/api/2026-10/graphql.json",
    "https://store.myshopify.com.attacker.example/admin",
    "http://store.myshopify.com/admin",
    "https://store.myshopify.com:8443/admin",
    "https://user:pass@api.webflow.com/v2/sites",
    "https://webflow.com/v2/sites",
    "https://wixapis.com/blog/v3/draft-posts",
    "not a url",
  ])("refuses a request outside the fixed provider API hosts before sending: %s", async (url) => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const result = await send({ ...graphql, url });
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "rejected" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends JSON or form bodies without following redirects and parses a bounded response", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ data: { ok: true } }))
      .mockResolvedValueOnce(Response.json({ access_token: "a" }));
    expect(await send(graphql)).toMatchObject({
      _tag: "Success",
      success: { data: { ok: true } },
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(graphql.url);
    expect(init).toMatchObject({
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "x-shopify-access-token": token,
      },
      body: JSON.stringify(graphql.json),
    });
    await send({
      url: "https://api.webflow.com/oauth/access_token",
      method: "POST",
      form: { code: "c", client_id: "id" },
    });
    const [, formInit] = fetchMock.mock.calls[1]!;
    expect(formInit?.headers).toMatchObject({
      "content-type": "application/x-www-form-urlencoded",
    });
    expect(String(formInit?.body)).toBe("code=c&client_id=id");
  });

  it.each([
    [400, "rejected"],
    [401, "rejected"],
    [404, "rejected"],
    [409, "rejected"],
    [422, "rejected"],
    [429, "rejected"],
    [500, "unknown"],
    [502, "unknown"],
    [504, "unknown"],
    [302, "unknown"],
  ] as const)("classifies HTTP %i as a %s outcome", async (status, outcome) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: token }), { status })
    );
    expect(await send(graphql)).toMatchObject({
      _tag: "Failure",
      failure: { outcome },
    });
  });

  it("treats network loss, redirects and unreadable success bodies as uncertain without leaking credentials", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError(`connect failed ${token}`))
      .mockResolvedValueOnce(new Response(`not json ${token}`))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: `bad token ${token}` }), {
          status: 403,
        })
      );
    for (const outcome of ["unknown", "unknown", "rejected"] as const) {
      const result = await send(graphql);
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure.outcome).toBe(outcome);
        expect(result.failure.message).not.toContain(token);
        expect(JSON.stringify(result.failure)).not.toContain(token);
      }
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("normalizes shop input to the permanent myshopify.com host", () => {
    expect(normalizeShopDomain("Store-1")).toBe("store-1.myshopify.com");
    expect(normalizeShopDomain("https://store.myshopify.com/admin")).toBe(
      "store.myshopify.com"
    );
    for (const value of [
      "store.example.com",
      "-store",
      "store.myshopify.com.evil.example",
      "",
      "a b",
    ]) {
      expect(normalizeShopDomain(value)).toBeNull();
    }
  });
});
