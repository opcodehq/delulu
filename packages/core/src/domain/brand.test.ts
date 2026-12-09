import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { BrandUrl, brandAccentForeground } from "./brand";

describe("approved brand presentation", () => {
  it.each([
    "http://assets.example.com/logo.png",
    "javascript:alert(1)",
    "data:image/svg+xml,<svg/>",
    "https://user:secret@assets.example.com/logo.png",
    "https://assets.example.com:8443/logo.png",
    "https://localhost/logo.png",
    "https://a.local/logo.png",
    "https://127.0.0.1/logo.png",
    "https://[::1]/logo.png",
  ])("rejects unsafe presentation URL %s", (url) => {
    expect(Schema.is(BrandUrl)(url)).toBe(false);
  });
  it("accepts public HTTPS links and chooses accessible accent text", () => {
    expect(
      Schema.is(BrandUrl)("https://assets.example.com/logo.png?rev=2")
    ).toBe(true);
    expect(brandAccentForeground("#ffffff")).toBe("#000000");
    expect(brandAccentForeground("#000000")).toBe("#ffffff");
    expect(brandAccentForeground("#4f46e5")).toBe("#ffffff");
    expect(brandAccentForeground("#ffff00")).toBe("#000000");
  });
});
