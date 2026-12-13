import { expect, it } from "vitest";
import { ROLE_SCOPE_CEILING, SCOPE_LABELS } from "../app/oauth/scope-labels";

it("separates delivery visibility from replay in OAuth consent", () => {
  expect(SCOPE_LABELS["webhooks:read"]).toContain("delivery attempts");
  expect(SCOPE_LABELS["webhooks:write"]).toContain("original endpoints");
  for (const role of ["viewer", "editor", "admin", "owner"] as const) {
    expect(ROLE_SCOPE_CEILING[role]).toContain("webhooks:read");
    expect(ROLE_SCOPE_CEILING[role].includes("webhooks:write")).toBe(
      role === "owner" || role === "admin"
    );
  }
});
