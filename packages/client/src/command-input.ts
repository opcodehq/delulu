import { Schema } from "effect";

const pathId = /^[a-zA-Z0-9_-]+$/;
export function identifier(value: string) {
  if (!pathId.test(value)) {
    throw new Error("Invalid resource ID");
  }
  return value;
}
export function decode<S extends Schema.Decoder<unknown, never>>(
  schema: S,
  input: unknown,
  operation: string
) {
  try {
    return Schema.decodeUnknownSync(schema)(input, {
      onExcessProperty: "error",
    });
  } catch {
    // Schema diagnostics may include the entire unpublished document.
    throw new Error("Invalid " + operation + " payload");
  }
}
