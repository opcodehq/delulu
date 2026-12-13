import { makeTokenCipher } from "@delulu/core";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import {
  AutomationKvNamespace,
  AutomationKvService,
} from "../src/automation-kv";
import { pendingTransfers } from "../src/pending-connection-transfer";

afterEach(() => vi.useRealTimers());
it("binds encrypted transfer credentials to the attempt and row revision for ten minutes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const store = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* AutomationKvNamespace;
    }).pipe(Effect.provide(AutomationKvService.memoryLayer()))
  );
  const pending = pendingTransfers(
    store,
    makeTokenCipher("test-transfer-secret")
  );
  const grant = {
    nonce: "first",
    revision: "current",
    access: "encrypted-credential",
    refresh: null,
    expiresIn: null,
    username: "writer",
    displayName: null,
    metadata: "{}",
  };
  await Effect.runPromise(pending.stage(grant));
  const stored = await store.get("connection:transfer:first");
  expect(stored).toBeTruthy();
  expect(stored).not.toContain("writer");
  await store.put("connection:transfer:other", stored!);
  await expect(
    Effect.runPromise(pending.read("other", "current"))
  ).rejects.toMatchObject({ _tag: "ConflictError" });
  await expect(
    Effect.runPromise(pending.read("first", "changed"))
  ).rejects.toMatchObject({ _tag: "ConflictError" });
  expect(await Effect.runPromise(pending.read("first", "current"))).toEqual(
    grant
  );
  vi.advanceTimersByTime(600_000);
  expect(await store.get("connection:transfer:first")).toBeNull();
  await expect(
    Effect.runPromise(pending.read("first", "current"))
  ).rejects.toMatchObject({ _tag: "ConflictError" });
});
