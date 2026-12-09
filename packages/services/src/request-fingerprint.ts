import { Effect } from "effect";

export const canonicalRequestJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalRequestJson).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(
        ([key, item]) => `${JSON.stringify(key)}:${canonicalRequestJson(item)}`
      )
      .join(",")}}`;
  }
  return JSON.stringify(value);
};
export const requestFingerprint = (value: unknown) =>
  Effect.promise(async () => {
    const bytes = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(canonicalRequestJson(value))
    );
    return Array.from(new Uint8Array(bytes), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
  });
