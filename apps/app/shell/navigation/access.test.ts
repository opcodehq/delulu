import { describe, expect, it } from "vitest";
import { canShowComposer, canShowNavigation } from "./access";

describe("reviewer navigation", () => {
  it("shows publishing views without exposing creation or administration", () => {
    expect(canShowNavigation("approver", "/posts")).toBe(true);
    expect(canShowNavigation("approver", "/calendar")).toBe(true);
    for (const path of [
      "/",
      "/post",
      "/socials",
      "/billing",
      "/agency",
      "/api-keys",
    ]) {
      expect(canShowNavigation("approver", path)).toBe(false);
    }
    expect(canShowComposer("approver")).toBe(false);
    expect(canShowComposer("viewer")).toBe(false);
    expect(canShowComposer(undefined)).toBe(false);
  });

  it("retains author and owner journeys", () => {
    expect(canShowComposer("editor")).toBe(true);
    expect(canShowComposer("owner")).toBe(true);
    expect(canShowNavigation("owner", "/agency")).toBe(true);
  });
});
