import { Schema } from "effect";
import { expect, it } from "vitest";
import { PlatformSettings } from "../domain/post-target";
import { linkedInCardIssue } from "./linkedin";
import { linkedInCardSchema } from "./post";

const card = {
  uri: "https://example.test/article?issue=123#top",
  title: "News",
};
const settings = (value: unknown) => ({
  platform: "LINKEDIN",
  values: { visibility: "PUBLIC", card: value },
});
it("accepts the largest supported article fields in both validation paths", () => {
  const full = {
    ...card,
    title: "a".repeat(399),
    description: "d".repeat(4085),
  };
  expect(Schema.decodeUnknownSync(PlatformSettings)(settings(full))).toEqual(
    settings(full)
  );
  expect(linkedInCardSchema.parse(full)).toEqual(full);
  expect(
    linkedInCardIssue(full, [{ mediaType: "IMAGE", altText: "a".repeat(4085) }])
  ).toBeUndefined();
  expect(
    linkedInCardIssue(card, [{ mediaType: "IMAGE", altText: "a".repeat(4086) }])
  ).toContain("4085");
});
it.each([
  { uri: "javascript:alert(1)" },
  { uri: "https://account:token@example.test" },
  { uri: "https://example.test/a b" },
  { uri: "https://example.test/" + "a".repeat(2048) },
  { title: " " },
  { title: "a".repeat(400) },
  { description: "d".repeat(4086) },
])("rejects invalid LinkedIn card fields at both boundaries (%#)", (patch) => {
  const invalid = { ...card, ...patch };
  expect(Schema.is(PlatformSettings)(settings(invalid))).toBe(false);
  expect(linkedInCardSchema.safeParse(invalid).success).toBe(false);
});
