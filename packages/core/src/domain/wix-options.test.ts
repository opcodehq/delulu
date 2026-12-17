import { Schema } from "effect";
import { expect, it } from "vitest";
import { ArticlePublicationCommand } from "./article";

const decode = Schema.decodeUnknownSync(ArticlePublicationCommand);
const ids = Array.from({ length: 31 }, () => crypto.randomUUID());
const command = (options: Record<string, unknown>) => ({
  connectionId: "site",
  operation: "update",
  expectedVersion: 2,
  idempotencyKey: "key",
  options: { provider: "wix", status: "draft", ...options },
});
it("keeps Wix selections at the limits and accepts existing drafts without terms", () => {
  for (const value of [
    command({}),
    command({ categoryIds: ids.slice(0, 10), tagIds: ids.slice(0, 30) }),
  ]) {
    expect(decode(value, { onExcessProperty: "error" })).toEqual(value);
  }
});
it.each([
  ["categoryIds", 10],
  ["tagIds", 30],
] as const)("rejects invalid Wix %s before queueing", (field, limit) => {
  for (const values of [
    [],
    ["unknown"],
    [ids[0], ids[0]!.toUpperCase()],
    ids.slice(0, limit + 1),
  ]) {
    expect(() =>
      decode(command({ [field]: values }), { onExcessProperty: "error" })
    ).toThrow();
  }
});
