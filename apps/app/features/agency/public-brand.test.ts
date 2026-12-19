import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPublicBrand } from "./public-brand";

const slug = "brand-1234567890abcdef12345678";
const presentation = {
  id: "brand_a",
  publicSlug: slug,
  displayName: "North Studio",
  accentColor: "#123456",
  revision: 1,
  logoUrl: null,
  darkLogoUrl: null,
  supportUrl: null,
  privacyUrl: null,
  termsUrl: null,
};
afterEach(() => vi.unstubAllGlobals());

describe("central-host brand resolution", () => {
  it("uses the configured API and never follows external redirects or caches public configuration", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify(presentation), { status: 200 })
      );
    vi.stubGlobal("fetch", fetch);
    expect(await loadPublicBrand(slug)).toEqual(presentation);
    expect(fetch).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`/v1/brands/${slug}$`)),
      { cache: "no-store", redirect: "manual" }
    );
  });
  it("rejects arbitrary identifiers before fetching and treats only actual 404 as missing", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    expect(await loadPublicBrand("../private")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(await loadPublicBrand(slug)).toBeNull();
    fetch.mockResolvedValue(new Response(null, { status: 503 }));
    await expect(loadPublicBrand(slug)).rejects.toThrow(
      "Could not load brand page"
    );
  });
  it("rejects a valid response belonging to another public page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          ...presentation,
          publicSlug: "brand-222222222222222222222222",
        })
      )
    );
    await expect(loadPublicBrand(slug)).rejects.toThrow(
      "Could not load brand page"
    );
  });
  it("rejects a malformed public response", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ ...presentation, logoUrl: "javascript:alert(1)" })
        )
    );
    await expect(loadPublicBrand(slug)).rejects.toThrow();
  });
});
