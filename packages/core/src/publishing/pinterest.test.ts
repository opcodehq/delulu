import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { pinterestContentIssue } from "./pin-content";
import { PinterestTargetValues, pinterestSettingsSchema } from "./pinterest";

const decode = Schema.decodeUnknownSync(PinterestTargetValues);
describe("Pinterest authored settings", () => {
  it("preserves board, section and authored click-through link in both API codecs", () => {
    const settings = {
      boardId: "222",
      boardSectionId: "333",
      destinationLink: "https://shop.example.test/vase",
    };
    expect(decode(settings)).toEqual(settings);
    expect(pinterestSettingsSchema.parse(settings)).toEqual(settings);
  });
  it.each([
    "javascript:alert(1)",
    "file:///tmp/image",
    "https://user:password@example.test",
    "relative/path",
  ])("rejects invalid destination %s", (destinationLink) => {
    expect(() => decode({ destinationLink })).toThrow();
    expect(pinterestSettingsSchema.safeParse({ destinationLink }).success).toBe(
      false
    );
  });
  it("allows incomplete draft fields without choosing a board", () => {
    expect(decode({ boardId: "", destinationLink: "" })).toEqual({
      boardId: "",
      destinationLink: "",
    });
  });
  it("rejects a board URL instead of treating it as an API identifier", () => {
    expect(() => decode({ boardId: "https://pinterest.com/board" })).toThrow();
  });
});

it("requires one supported asset and honors exact title and description limits", () => {
  const pin = {
    title: "T".repeat(100),
    text: "D".repeat(500),
    media: ["image"],
  };
  const check = (media: string[]) =>
    pinterestContentIssue([{ ...pin, media }], (item) => item);
  expect(check(["IMAGE"])).toBeUndefined();
  expect(check(["video"])).toBeUndefined();
  for (const types of [
    [],
    ["document"],
    ["image", "image"],
    ["video", "image"],
  ]) {
    expect(check(types)).toContain("one ready image or video");
  }
});
