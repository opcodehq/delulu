import { describe, expect, it } from "vitest";
import {
  getAllCharacterLimits,
  getAllMediaRules,
  listConnectionMetadata,
} from "./catalog";
import {
  listConnections,
  getAllCharacterLimits as runtimeLimits,
  getAllMediaRules as runtimeMedia,
} from "./registry";

describe("browser connection metadata", () => {
  it("preserves every registered provider and uses its existing metadata/rule objects", () => {
    const metadata = listConnectionMetadata();
    const runtime = listConnections();
    expect(metadata.map((item) => item.id)).toEqual(
      runtime.map((item) => item.id)
    );
    for (const item of runtime) {
      const browser = metadata.find((value) => value.id === item.id)!;
      expect(browser.meta).toBe(item.meta);
      expect(browser.rules).toBe(item.rules);
      expect(getAllMediaRules()[item.id]).toBe(item.rules.media);
      expect(getAllCharacterLimits()[item.id]).toBe(item.rules.maxLength);
    }
  });
  it("exposes Google Business photo and summary limits to the composer", () => {
    expect(getAllMediaRules().GOOGLE_BUSINESS).toMatchObject({
      maxImages: 1,
      requiresVideo: false,
      allowsMultipleImages: false,
    });
    expect(getAllCharacterLimits().GOOGLE_BUSINESS).toBe(1500);
  });
  it("keeps the existing runtime helper exports compatible", () => {
    expect(runtimeMedia()).toEqual(getAllMediaRules());
    expect(runtimeLimits()).toEqual(getAllCharacterLimits());
  });
});
