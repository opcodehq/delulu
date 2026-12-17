import {
  AuthConfig,
  ConnectionStateService,
  ConnectionsService,
  SetupService,
} from "@delulu/services";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { describe, expect, it, vi } from "vitest";
import { ConnectionRoutes } from "./connection-routes";

const bodies = {
  "facebook-page": {
    state: "signed",
    selectionId: "selection",
    targetId: "123",
  },
  facebook: { state: "signed", code: "code", pageId: "page", pageName: "Page" },
  linkedin: { state: "signed", selectionId: "selection", targetId: "member" },
  "google-business": {
    state: "signed",
    selectionId: "selection",
    targetId: "locations/1",
  },
};

function makeHandler(reconcileDefect = false) {
  const complete = vi.fn(() =>
    Effect.succeed({ status: "created", profileId: "member", name: "Member" })
  );
  const reconcile = vi.fn(() =>
    reconcileDefect
      ? Effect.die("setup unavailable")
      : Effect.fail("setup unavailable")
  );
  const dependencies = Layer.mergeAll(
    Layer.succeed(ConnectionsService, {
      completeFacebook: complete,
      completeFacebookPage: complete,
      listFacebookPages: () =>
        Effect.succeed({
          targets: [
            { id: "123", name: "Store", canPublish: true, canAnalyze: true },
          ],
        }),
      completeLinkedIn: complete,
      completeGoogleBusiness: complete,
      listGoogleBusinessLocations: (input: { selectionId: string }) =>
        input.selectionId === "expired"
          ? Effect.fail({ _tag: "ConflictError" })
          : Effect.succeed({
              targets: [
                {
                  id: "locations/1",
                  account: "accounts/1",
                  title: "Bakery",
                  eligible: true,
                },
              ],
            }),
    } as unknown as ConnectionsService["Service"]),
    Layer.succeed(ConnectionStateService, {
      verify: () =>
        Effect.succeed({ principal: "u:user", workspaceId: "workspace" }),
    } as unknown as ConnectionStateService["Service"]),
    Layer.succeed(SetupService, {
      status: reconcile,
    } as unknown as SetupService["Service"]),
    Layer.succeed(AuthConfig, {
      clerkIssuer: "",
      clerkJwtKey: "",
      asIssuer: "",
      apiResource: "",
      appBaseUrl: "https://app.test",
    })
  );
  return {
    ...HttpRouter.toWebHandler(
      ConnectionRoutes.pipe(Layer.provide(dependencies)),
      { disableLogger: true }
    ),
    complete,
    reconcile,
  };
}

describe.each([
  "facebook",
  "facebook-page",
  "linkedin",
  "google-business",
] as const)("%s completion", (provider) => {
  it.each([
    "{",
    "{}",
    JSON.stringify({ ...bodies[provider], state: 42 }),
  ])("returns 400 for malformed input %s", async (body) => {
    const app = makeHandler();
    try {
      const response = await app.handler(
        new Request(`https://api.test/v1/connections/${provider}/complete`, {
          method: "POST",
          body,
        })
      );
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(app.complete).not.toHaveBeenCalled();
    } finally {
      await app.dispose();
    }
  });

  it.each([
    false,
    true,
  ])("preserves committed success when reconciliation fails (defect=%s)", async (defect) => {
    const app = makeHandler(defect);
    try {
      const response = await app.handler(
        new Request(`https://api.test/v1/connections/${provider}/complete`, {
          method: "POST",
          body: JSON.stringify(bodies[provider]),
        })
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({ status: "created" });
      expect(app.complete).toHaveBeenCalledOnce();
      expect(app.reconcile).toHaveBeenCalledOnce();
    } finally {
      await app.dispose();
    }
  });
});

describe("Business Profile location listing", () => {
  it.each([
    ["selection", 200, { targets: [{ id: "locations/1", title: "Bakery" }] }],
    [
      "expired",
      400,
      {
        error: {
          code: "ConflictError",
          message: "Business Profile location selection expired",
        },
      },
    ],
  ])("lists locations for selection %s", async (selection, status, body) => {
    const app = makeHandler();
    try {
      const response = await app.handler(
        new Request(
          `https://api.test/v1/connections/google-business/targets?state=signed&selection=${selection}`
        )
      );
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject(body);
    } finally {
      await app.dispose();
    }
  });
});

it("lists available Facebook Pages for the destination picker", async () => {
  const app = makeHandler();
  try {
    const response = await app.handler(
      new Request(
        "https://api.test/v1/connections/facebook-page/targets?state=signed&selection=selection"
      )
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      targets: [
        { id: "123", name: "Store", canPublish: true, canAnalyze: true },
      ],
    });
  } finally {
    await app.dispose();
  }
});
