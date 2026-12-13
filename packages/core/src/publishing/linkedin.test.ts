import { Schema } from "effect";
import { expect, it } from "vitest";
import { PlatformSettings } from "../domain/post-target";
import { linkedInCardIssue } from "./linkedin";
import {
  linkedInCardSchema,
  linkedInPollSchema,
  providerSettingSchema,
} from "./post";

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

const poll = {
  question: "a".repeat(140),
  options: ["a".repeat(30), "b", "c", "d"],
  duration: "FOURTEEN_DAYS",
};
const accepts = (value: unknown, withCard = false) =>
  Schema.is(PlatformSettings)({
    platform: "LINKEDIN",
    values: {
      visibility: "PUBLIC",
      poll: value,
      ...(withCard ? { card } : {}),
    },
  });
it("allows a full LinkedIn poll without an article", () => {
  expect(accepts(poll)).toBe(true);
  expect(accepts(poll, true)).toBe(false);
  expect(linkedInPollSchema.parse(poll)).toEqual(poll);
});
it.each([
  { duration: "TWO_DAYS" },
  { question: " " },
  { question: "a".repeat(141) },
  { options: ["one"] },
  { options: ["1", "2", "3", "4", "5"] },
  { options: ["1", " "] },
  { options: ["1", "b".repeat(31)] },
])("rejects invalid LinkedIn poll fields (%#)", (patch) => {
  const value = { ...poll, ...patch };
  expect(accepts(value)).toBe(false);
  expect(linkedInPollSchema.safeParse(value).success).toBe(false);
});

it.each([
  [{ reshareOf: "urn:li:share:6957408550713184256" }, true],
  [{ reshareOf: "urn:li:ugcPost:11" }, true],
  [{ reshareOf: "urn:li:share:0" }, false],
  [{ reshareOf: "urn:li:activity:11" }, false],
  [{ reshareOf: "urn:li:share:42?query" }, false],
  [{ reshareOf: "" }, false],
  [{ reshareOf: "urn:li:share:42", poll }, false],
  [{ reshareOf: "urn:li:share:42", card }, false],
] as const)("checks LinkedIn reshare targets at both boundaries (%#)", (patch, valid) => {
  const values = { visibility: "PUBLIC", ...patch };
  expect(Schema.is(PlatformSettings)({ platform: "LINKEDIN", values })).toBe(
    valid
  );
  expect(
    providerSettingSchema.safeParse({
      type: "LINKEDIN",
      socialProviderId: "member",
      settings: values,
    }).success
  ).toBe(valid);
});
