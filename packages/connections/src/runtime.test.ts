import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  ambiguousPublish,
  isDefinitePublishFailure,
  tokenExpired,
} from "./errors";
import { runPublish } from "./runtime";
import { ConnectionStore } from "./services/connection-store";

const missingConnection = Layer.succeed(
  ConnectionStore,
  ConnectionStore.of({
    getSocialProviderWithDecryptedTokens: () => Effect.succeed(null),
    updateSocialProvider: () => Effect.void,
  })
);

const content = (segments: number) => ({
  postId: "post_1",
  socialProviderId: "connection_1",
  content: Array.from({ length: segments }, (_, order) => ({
    order,
    name: `Segment ${order + 1}`,
    text: "Hello",
    tags: [],
    media: [],
  })),
});

describe("publish failure classification", () => {
  it("marks definite rejections retry-safe and ambiguous creates unsafe", () => {
    expect(isDefinitePublishFailure(tokenExpired("x"))).toBe(true);
    expect(isDefinitePublishFailure(ambiguousPublish("x"))).toBe(false);
  });

  it("reports a missing connection as a definite failure for a single segment", async () => {
    const outcome = await runPublish(
      "BLUESKY",
      { content: content(1), socialProviderId: "connection_1" },
      missingConnection
    );
    expect(outcome).toMatchObject({
      status: "FAILED",
      retryable: false,
      retrySafe: true,
    });
  });

  it("does not prove a multi-segment failure created nothing", async () => {
    const outcome = await runPublish(
      "LINKEDIN",
      { content: content(2), socialProviderId: "connection_1" },
      missingConnection
    );
    expect(outcome).toMatchObject({ status: "FAILED", retrySafe: false });
  });

  it.each([
    "TWITTER",
    "THREADS",
  ] as const)("keeps definite %s thread failures retry-safe because segments are checkpointed", async (platform) => {
    const outcome = await runPublish(
      platform,
      { content: content(3), socialProviderId: "connection_1" },
      missingConnection
    );
    expect(outcome).toMatchObject({ status: "FAILED", retrySafe: true });
  });
});
