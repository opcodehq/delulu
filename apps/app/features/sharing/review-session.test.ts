import { afterEach, expect, it, vi } from "vitest";
import { pendingReview, reviewStep, startReview } from "./review-session";

const token = "r1.share_link_123456789012." + "a".repeat(64);
const brand = {
  id: "studio",
  revision: 1,
  publicSlug: "brand-" + "1".repeat(24),
  displayName: "Studio",
  accentColor: "#123456",
  supportUrl: null,
  termsUrl: null,
  privacyUrl: null,
  logoUrl: null,
  darkLogoUrl: null,
};
afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});
it("keeps the original review in this session, scoped to the brand revision and one return", () => {
  const path = startReview(brand, token)!;
  expect(path).not.toContain(token);
  const id = path.split("/")[4]!;
  expect(reviewStep([id, "sign-in", "factor-one"])).toEqual({
    id,
    action: "sign-in",
  });
  expect(reviewStep([id, "redirect"])).toBeNull();
  expect(reviewStep(["../other", "sign-in"])).toBeNull();
  expect(pendingReview({ ...brand, revision: 2 }, id, true)).toBeNull();
  expect(pendingReview(brand, id, false)).toEqual({
    destination: null,
    expiresAt: expect.any(Number),
  });
  expect(pendingReview(brand, id, true)?.destination).toBe("/share/" + token);
  expect(pendingReview(brand, id, true)).toBeNull();
});
it("rejects expired, future and substituted destinations", () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  for (const time of [999, 901_000]) {
    now.mockReturnValue(1000);
    const id = startReview(brand, token)!.split("/")[4]!;
    now.mockReturnValue(time);
    expect(pendingReview(brand, id, true)).toBeNull();
    expect(sessionStorage.length).toBe(0);
  }
  expect(startReview(brand, "https://example.com")).toBeNull();
  const id = startReview(brand, token)!.split("/")[4]!;
  const key = sessionStorage.key(0)!;
  sessionStorage.setItem(
    key,
    sessionStorage.getItem(key)!.replace(token, "//other.example")
  );
  expect(pendingReview(brand, id, true)).toBeNull();
});
