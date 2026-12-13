import { Effect, Schema } from "effect";
import { readBoundedJson } from "./bounded-json";

export function advertisingJson<S extends Schema.Decoder<unknown, never>>(
  url: URL,
  init: RequestInit,
  schema: S,
  limit: number,
  deniedStatuses: readonly number[] = [401, 403]
) {
  return Effect.gen(function* () {
    const result = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(url, {
          ...init,
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return { ok: false as const, status: response.status };
        }
        return {
          ok: true as const,
          value: await readBoundedJson(response, limit),
        };
      },
      catch: () => "unavailable" as const,
    });
    if (!result.ok) {
      return yield* Effect.fail(
        deniedStatuses.includes(result.status)
          ? ("denied" as const)
          : ("unavailable" as const)
      );
    }
    return yield* Schema.decodeUnknownEffect(schema)(result.value).pipe(
      Effect.mapError(() => "invalid" as const)
    );
  });
}
