import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const FIND_GRANT_BLOCK = /const findGrant = [\s\S]*?\n {6}\}\);/;
const FIND_REFRESH_BLOCK = /const findRefresh = [\s\S]*?\n {6}\}\);/;
const FIND_DEVICE_BLOCK = /const findDeviceByHash = [\s\S]*?\n {6}\}\);/;

describe("OAuthFlowService Hyperdrive cache safety", () => {
  const source = readFileSync(
    resolve(import.meta.dirname, "../src/oauth-flow.ts"),
    "utf8"
  );

  it("marks mutable OAuth lookups uncacheable by Hyperdrive and uses DB clock for device polling", () => {
    const findGrant = source.match(FIND_GRANT_BLOCK)?.[0];
    const findRefresh = source.match(FIND_REFRESH_BLOCK)?.[0];
    const findDeviceByHash = source.match(FIND_DEVICE_BLOCK)?.[0];

    expect(findGrant).toContain("CURRENT_TIMESTAMP IS NOT NULL");
    expect(findRefresh).toContain("CURRENT_TIMESTAMP IS NOT NULL");
    expect(findDeviceByHash).toContain("CURRENT_TIMESTAMP IS NOT NULL");
    expect(findDeviceByHash).toContain("now() AS server_now");
  });
});
