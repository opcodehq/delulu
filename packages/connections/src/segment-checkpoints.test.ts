import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { publishRejected } from "./errors";
import { publishSegments } from "./segment-checkpoints";

const isId = (value: unknown): value is string => typeof value === "string";

describe("publishSegments", () => {
  it("resumes after stored receipts and persists each new one first", async () => {
    const persisted: string[][] = [];
    const publish = vi.fn((segment: string, previous: readonly string[]) =>
      Effect.succeed(`${segment}<-${previous.at(-1)}`)
    );
    const receipts = await Effect.runPromise(
      publishSegments({
        provider: "Test",
        segments: ["a", "b", "c"],
        stored: ["a<-none"],
        isReceipt: isId,
        persist: async (value) => {
          persisted.push([...value]);
        },
        publish,
      })
    );
    expect(publish.mock.calls.map(([segment]) => segment)).toEqual(["b", "c"]);
    expect(receipts).toEqual(["a<-none", "b<-a<-none", "c<-b<-a<-none"]);
    expect(persisted).toEqual([
      ["a<-none", "b<-a<-none"],
      ["a<-none", "b<-a<-none", "c<-b<-a<-none"],
    ]);
  });

  it("reports a lost checkpoint as uncertain and stops", async () => {
    const publish = vi.fn(() => Effect.succeed("id"));
    const error = await Effect.runPromise(
      publishSegments({
        provider: "Test",
        segments: ["a", "b"],
        stored: undefined,
        isReceipt: isId,
        persist: () => Promise.reject(new Error("lease lost")),
        publish,
      }).pipe(Effect.flip)
    );
    expect(error.code).toBe("AMBIGUOUS_PUBLISH");
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["not an array", "a"],
    ["a malformed receipt", [1]],
    ["more receipts than segments", ["a", "b", "c"]],
  ])("rejects stored progress with %s before any request", async (_label, stored) => {
    const publish = vi.fn(() => Effect.succeed("id"));
    const error = await Effect.runPromise(
      publishSegments({
        provider: "Test",
        segments: ["a", "b"],
        stored,
        isReceipt: isId,
        persist: async () => undefined,
        publish,
      }).pipe(Effect.flip)
    );
    expect(error).toEqual(
      publishRejected("Test", "Stored thread progress is invalid")
    );
    expect(publish).not.toHaveBeenCalled();
  });

  it("refuses a multi-segment thread without durable progress", async () => {
    const error = await Effect.runPromise(
      publishSegments({
        provider: "Test",
        segments: ["a", "b"],
        stored: undefined,
        isReceipt: isId,
        publish: () => Effect.succeed("id"),
      }).pipe(Effect.flip)
    );
    expect(error.message).toContain("Durable thread progress is unavailable");
  });
});
