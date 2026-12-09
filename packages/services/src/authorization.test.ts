import { type AuthContext, makeId, UserId } from "@delulu/core";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { AuthorizationService } from "./authorization";

const key: AuthContext = {
  userId: makeId(UserId),
  credential: "apiKey",
  scopes: ["posts:read", "posts:write", "members:write"],
  frozenRole: "owner",
};

describe("live credential authority", () => {
  it("immediately narrows an existing key after its creator is demoted", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const auth = yield* AuthorizationService;
        return {
          effective: auth.effectiveScopes(key, "viewer"),
          denied: yield* auth
            .requireScope(key, "viewer", "posts:write")
            .pipe(Effect.flip),
        };
      }).pipe(Effect.provide(AuthorizationService.layer))
    );
    expect(result.effective).toEqual(["posts:read"]);
    expect(result.denied._tag).toBe("ForbiddenError");
  });

  it("does not expand an old key after its creator is promoted", async () => {
    const effective = await Effect.runPromise(
      Effect.gen(function* () {
        const auth = yield* AuthorizationService;
        return auth.effectiveScopes({ ...key, frozenRole: "viewer" }, "owner");
      }).pipe(Effect.provide(AuthorizationService.layer))
    );
    expect(effective).toEqual(["posts:read"]);
  });

  it("preserves explicit OAuth scope limits and full session ceilings", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const auth = yield* AuthorizationService;
        return {
          oauth: auth.effectiveScopes(
            {
              ...key,
              credential: "oauth",
              frozenRole: undefined,
              scopes: ["posts:read"],
            },
            "owner"
          ),
          session: auth.effectiveScopes(
            {
              ...key,
              credential: "session",
              frozenRole: undefined,
              scopes: "full",
            },
            "viewer"
          ),
        };
      }).pipe(Effect.provide(AuthorizationService.layer))
    );
    expect(result.oauth).toEqual(["posts:read"]);
    expect(result.session).not.toContain("posts:write");
  });
});
