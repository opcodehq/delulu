import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClerkAdminConfig } from "./clerk-admin";
import { VerifiedRecipientService } from "./verified-recipient";

const app = (secretKey = "local-test-secret") =>
  VerifiedRecipientService.layer.pipe(
    Layer.provide(Layer.succeed(ClerkAdminConfig, { secretKey }))
  );
const check = (email = "client@example.test", secretKey?: string) =>
  Effect.gen(function* () {
    const service = yield* VerifiedRecipientService;
    return yield* service
      .requireEmail("identity_client", email)
      .pipe(Effect.result);
  }).pipe(Effect.provide(app(secretKey)));
afterEach(() => vi.unstubAllGlobals());

describe("verified invitation recipients", () => {
  it("matches the authenticated external identity and a verified email, ignoring email case", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        id: "identity_client",
        email_addresses: [
          {
            email_address: "CLIENT@example.test",
            verification: { status: "verified" },
          },
        ],
      })
    );
    vi.stubGlobal("fetch", fetcher);
    expect((await Effect.runPromise(check()))._tag).toBe("Success");
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.clerk.com/v1/users/identity_client",
      expect.objectContaining({
        headers: { authorization: "Bearer local-test-secret" },
      })
    );
  });

  it.each([
    {
      id: "identity_other",
      email_addresses: [
        {
          email_address: "client@example.test",
          verification: { status: "verified" },
        },
      ],
    },
    {
      id: "identity_client",
      email_addresses: [
        {
          email_address: "client@example.test",
          verification: { status: "unverified" },
        },
      ],
    },
    {
      id: "identity_client",
      email_addresses: [
        {
          email_address: "different@example.test",
          verification: { status: "verified" },
        },
      ],
    },
  ])("rejects a different identity, address or unverified email", async (body) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body)));
    const outcome = await Effect.runPromise(check());
    expect(outcome._tag).toBe("Failure");
    if (outcome._tag === "Failure") {
      expect(outcome.failure._tag).toBe("ForbiddenError");
    }
  });

  it("fails closed on missing configuration and provider errors", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const unconfigured = await Effect.runPromise(
      check("client@example.test", "")
    );
    expect(unconfigured._tag).toBe("Failure");
    expect(fetcher).not.toHaveBeenCalled();
    const unavailable = await Effect.runPromise(check());
    expect(unavailable._tag).toBe("Failure");
    if (unavailable._tag === "Failure") {
      expect(unavailable.failure._tag).toBe("ConflictError");
    }
  });
});
