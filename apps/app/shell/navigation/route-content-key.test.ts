import { describe, expect, it } from "vitest";
import { routeContentKey } from "./route-content-key";

describe("route state ownership", () => {
  it("retains agency forms across bootstrap and customer selection", () => {
    for (const path of [
      "/agency",
      "/agency/customers",
      "/agency/invitations",
    ]) {
      expect(routeContentKey(null, path)).toBe(
        routeContentKey("workspace_a", path)
      );
      expect(routeContentKey("workspace_a", path)).toBe(
        routeContentKey("workspace_b", path)
      );
    }
  });
  it("keeps workspace content isolated and does not match similar paths", () => {
    for (const path of ["/posts", "/articles", "/agency-notes"]) {
      expect(routeContentKey(null, path)).not.toBe(
        routeContentKey("workspace_a", path)
      );
      expect(routeContentKey("workspace_a", path)).not.toBe(
        routeContentKey("workspace_b", path)
      );
    }
  });
});
