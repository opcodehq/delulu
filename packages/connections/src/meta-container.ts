import axios from "axios";
import { Effect } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  fromUnknownCreate,
  fromUnknownHttp,
  publishRejected,
} from "./errors";

export interface Container {
  id: string;
}
export const REQUEST_TIMEOUT = 30_000;
export const isSegmentId = (id: unknown): id is string =>
  typeof id === "string" && id.trim().length > 0;

export const postContainer = (
  provider: string,
  url: string,
  publishing = false
): Effect.Effect<Container, ConnectionError> =>
  Effect.tryPromise({
    try: () =>
      axios
        .post<Container>(url, undefined, { timeout: REQUEST_TIMEOUT })
        .then((r) => r.data),
    catch: (e) =>
      publishing
        ? fromUnknownCreate(provider, e)
        : fromUnknownHttp(provider, e),
  }).pipe(
    Effect.flatMap((result) => {
      if (isSegmentId(result?.id)) {
        return Effect.succeed(result);
      }
      return Effect.fail(
        publishing
          ? ambiguousPublish(provider)
          : publishRejected(provider, "Missing container ID")
      );
    })
  );
