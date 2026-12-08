import { ForbiddenError } from "@delulu/contracts";
import type { AuthContext } from "@delulu/core";
import { Effect } from "effect";

export const requireFirstPartySession = Effect.fn("requireFirstPartySession")(
  function* (auth: AuthContext) {
    if (
      auth.credential !== "session" ||
      auth.scopes !== "full" ||
      auth.boundWorkspaceId !== undefined
    ) {
      return yield* new ForbiddenError({
        message: "Administration requires an unrestricted first-party session",
      });
    }
  }
);
