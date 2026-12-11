import { Effect } from "effect";
import type { CmsHttp, CmsHttpRequest } from "../../src/cms-http";
import { CmsRequestError } from "../../src/cms-http";

type Reply = unknown | CmsRequestError;

/**
 * Recorded provider transport: replies are consumed in order and every request
 * is captured. An unexpected extra request fails the test instead of passing.
 */
export const fakeCmsHttp = (...replies: Reply[]) => {
  const requests: CmsHttpRequest[] = [];
  const service: CmsHttp["Service"] = {
    request: (input) => {
      requests.push(input);
      if (replies.length === 0) {
        return Effect.fail(
          new CmsRequestError({
            message: `Unexpected provider request ${input.method} ${input.url}`,
            outcome: "rejected",
          })
        );
      }
      const reply = replies.shift();
      return reply instanceof CmsRequestError
        ? Effect.fail(reply)
        : Effect.succeed(reply);
    },
  };
  return { service, requests, remaining: () => replies.length };
};

export const rejectedReply = () =>
  new CmsRequestError({ message: "Provider rejected", outcome: "rejected" });
export const unknownReply = () =>
  new CmsRequestError({ message: "Provider unknown", outcome: "unknown" });

export const run = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.result(effect));
