import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchNoRedirect } from "./http";

describe("fetchNoRedirect", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("passes redirect: 'manual' and returns non-redirect responses", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await fetchNoRedirect("https://example.com/api", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.com/api",
      expect.objectContaining({ method: "POST", redirect: "manual" })
    );
  });

  it("rejects 3xx redirect responses without following them", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.redirect("https://evil.example/steal", 302));
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchNoRedirect("https://example.com/oauth")).rejects.toThrow(
      "Unexpected HTTP redirect (302)"
    );
  });
});
