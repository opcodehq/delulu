import { Schema } from "effect";
import { Model } from "effect/schema";
import { describe, expect, it } from "vitest";
import { BigIntValue, JsonColumn } from "./shared";

describe("JSON database columns", () => {
  const array = JsonColumn(Schema.Array(Schema.String));
  const object = JsonColumn(Schema.Struct({ name: Schema.String }));

  it("encodes arrays as JSON strings and decodes parsed database arrays", () => {
    expect(Schema.encodeSync(array)([])).toBe("[]");
    expect(Schema.encodeSync(array)(["first", "second"])).toBe(
      '["first","second"]'
    );
    expect(Schema.decodeUnknownSync(array)(["first", "second"])).toEqual([
      "first",
      "second",
    ]);
    expect(Schema.decodeUnknownSync(array)('["first"]')).toEqual(["first"]);
  });

  it("round trips objects from both database parser representations", () => {
    const value = { name: "Ada" };
    const encoded = Schema.encodeSync(object)(value);
    expect(encoded).toBe('{"name":"Ada"}');
    expect(Schema.decodeUnknownSync(object)(encoded)).toEqual(value);
    expect(Schema.decodeUnknownSync(object)(value)).toEqual(value);
  });

  it("rejects malformed JSON and values that violate the field schema", () => {
    expect(() => Schema.decodeUnknownSync(array)("[invalid")).toThrow();
    expect(() => Schema.decodeUnknownSync(array)("[1]")).toThrow();
    expect(() => Schema.decodeUnknownSync(object)({ name: 1 })).toThrow();
    expect(() => Schema.encodeUnknownSync(array)([1])).toThrow();
  });

  it("reports serialization failures through the schema error channel", () => {
    const unknown = JsonColumn(Schema.Unknown);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(Schema.encodeUnknownResult(unknown)(circular)._tag).toBe("Failure");
    expect(Schema.encodeUnknownResult(unknown)(1n)._tag).toBe("Failure");
  });
});

describe("bigint database fields", () => {
  class Counter extends Model.Class<Counter>("Counter")({
    value: BigIntValue,
  }) {}
  const value = 9007199254740993n;

  it("decodes native and text database values without losing precision", () => {
    expect(Schema.decodeUnknownSync(Counter)({ value }).value).toBe(value);
    expect(
      Schema.decodeUnknownSync(Counter)({ value: String(value) }).value
    ).toBe(value);
    expect(() => Schema.decodeUnknownSync(Counter)({ value: 1.5 })).toThrow();
    expect(() => Schema.decodeUnknownSync(Counter)({ value: "1.5" })).toThrow();
  });

  it("keeps insert, update, and JSON representations as decimal strings", () => {
    expect(Schema.encodeSync(Counter.insert)({ value })).toEqual({
      value: String(value),
    });
    expect(Schema.encodeSync(Counter.update)({ value })).toEqual({
      value: String(value),
    });
    expect(Schema.encodeSync(Counter.json)({ value })).toEqual({
      value: String(value),
    });
    expect(
      Schema.decodeUnknownSync(Counter.json)({ value: String(value) })
    ).toEqual({ value });
  });
});
