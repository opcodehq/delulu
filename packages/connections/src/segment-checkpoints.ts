import { Effect } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  publishRejected,
} from "./errors";

interface PublishSegmentsInput<Segment, Receipt> {
  readonly provider: string;
  readonly segments: readonly Segment[];
  /** Receipts saved by an earlier attempt, read from provider state. */
  readonly stored: unknown;
  readonly isReceipt: (value: unknown) => value is Receipt;
  /** Durably records every confirmed receipt before the next request. */
  readonly persist?: (receipts: readonly Receipt[]) => Promise<void>;
  readonly publish: (
    segment: Segment,
    previous: readonly Receipt[]
  ) => Effect.Effect<Receipt, ConnectionError>;
}

/**
 * Publishes ordered thread segments. Each confirmed segment is persisted before
 * the next one is sent, so a retry resumes after the last confirmed segment and
 * never re-posts earlier ones. A lost checkpoint is an uncertain outcome.
 */
export const publishSegments = <Segment, Receipt>(
  input: PublishSegmentsInput<Segment, Receipt>
): Effect.Effect<Receipt[], ConnectionError> =>
  Effect.gen(function* () {
    const stored = input.stored ?? [];
    if (
      !Array.isArray(stored) ||
      stored.length > input.segments.length ||
      !stored.every(input.isReceipt)
    ) {
      return yield* publishRejected(
        input.provider,
        "Stored thread progress is invalid"
      );
    }
    if (input.segments.length > 1 && !input.persist) {
      return yield* publishRejected(
        input.provider,
        "Durable thread progress is unavailable"
      );
    }
    const receipts: Receipt[] = [...stored];
    for (const segment of input.segments.slice(receipts.length)) {
      receipts.push(yield* input.publish(segment, receipts));
      const persist = input.persist;
      if (persist) {
        const snapshot = [...receipts];
        yield* Effect.tryPromise({
          try: () => persist(snapshot),
          catch: () => ambiguousPublish(input.provider),
        });
      }
    }
    return receipts;
  });
