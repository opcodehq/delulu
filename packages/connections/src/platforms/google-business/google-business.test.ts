import { makeTokenCipher } from "@delulu/core";
import {
  type GoogleBusinessSettings,
  validateGoogleBusinessContent,
} from "@delulu/core/publishing/google-business";
import type { SocialPublishInputType } from "@delulu/core/publishing/post";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPublish } from "../../runtime";
import {
  ConnectionStore,
  type SocialProviderTokens,
} from "../../services/connection-store";
import type { ConnectionTemporaryStore } from "../../types";
import { googleBusinessAuth } from "./auth";
import {
  connectGoogleBusinessLocation,
  discoverGoogleBusinessLocations,
  listStoredGoogleBusinessLocations,
} from "./locations";
import {
  buildGoogleBusinessLocalPost,
  classifyGoogleBusinessCreateFailure,
  googleBusinessPublisher,
} from "./publish";
import { googleBusinessRules } from "./rules";

const ACCESS = "ya29.private-access-token";
const REFRESH = "1//private-refresh-token";
const LOCAL_POSTS =
  "https://mybusiness.googleapis.com/v4/accounts/111/locations/222/localPosts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const memoryStore = () => {
  const values = new Map<string, string>();
  const store: ConnectionTemporaryStore = {
    get: (key) => Promise.resolve(values.get(key) ?? null),
    put: (key, value) => {
      values.set(key, value);
      return Promise.resolve();
    },
    delete: (key) => {
      values.delete(key);
      return Promise.resolve();
    },
  };
  return { store, values };
};

const profile = (
  overrides: Partial<SocialProviderTokens> = {}
): SocialProviderTokens => ({
  _id: "connection_gbp",
  socialType: "GOOGLE_BUSINESS",
  accessToken: ACCESS,
  refreshToken: REFRESH,
  profileId: "locations/222",
  expiresIn: Date.now() + 24 * 60 * 60 * 1000,
  googleBusinessAccount: "accounts/111",
  ...overrides,
});

const storeLayer = (value: SocialProviderTokens | null = profile()) =>
  Layer.succeed(ConnectionStore, {
    getSocialProviderWithDecryptedTokens: () => Effect.succeed(value),
    updateSocialProvider: () => Effect.void,
  });

const content = (
  settings: GoogleBusinessSettings,
  segment: Partial<SocialPublishInputType["content"][number]> = {}
): SocialPublishInputType => ({
  postId: "post_gbp",
  socialProviderId: "connection_gbp",
  content: [
    {
      order: 0,
      name: "Segment 1",
      text: "Fresh pastries every morning.",
      tags: [],
      media: [
        { mediaType: "IMAGE", url: "https://media.example.test/bakery.jpg" },
      ],
      ...segment,
    },
  ],
  providerSettings: {
    socialProviderId: "connection_gbp",
    type: "GOOGLE_BUSINESS",
    settings,
  },
});

const created = (state = "LIVE") =>
  Response.json({
    name: "accounts/111/locations/222/localPosts/333",
    searchUrl: "https://local.google.com/place?id=1&use=posts&lpsid=333",
    state,
  });

const publishOutcome = (value: SocialPublishInputType, store = storeLayer()) =>
  runPublish(
    "GOOGLE_BUSINESS",
    { content: value, socialProviderId: "connection_gbp" },
    store
  );

const sentBody = (fetcher: ReturnType<typeof vi.fn>) =>
  JSON.parse(String((fetcher.mock.calls[0]?.[1] as RequestInit).body));

describe("Business Profile local post request shapes", () => {
  it("publishes an update with photo, language and button to the selected location", async () => {
    const fetcher = vi.fn().mockResolvedValue(created());
    vi.stubGlobal("fetch", fetcher);
    const outcome = await publishOutcome(
      content({
        topicType: "STANDARD",
        languageCode: "en-US",
        callToActionType: "LEARN_MORE",
        callToActionUrl: "https://bakery.example.test/menu",
        // Hidden fields from another post type are never sent.
        offerCouponCode: "SAVE10",
        eventTitle: "Stale",
      })
    );
    expect(outcome).toMatchObject({
      status: "PUBLISHED",
      result: {
        platformPostId: "accounts/111/locations/222/localPosts/333",
        platformPostUrl:
          "https://local.google.com/place?id=1&use=posts&lpsid=333",
        platformId: "locations/222",
      },
    });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(LOCAL_POSTS);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${ACCESS}`
    );
    expect(sentBody(fetcher)).toEqual({
      topicType: "STANDARD",
      languageCode: "en-US",
      summary: "Fresh pastries every morning.",
      callToAction: {
        actionType: "LEARN_MORE",
        url: "https://bakery.example.test/menu",
      },
      media: [
        {
          mediaFormat: "PHOTO",
          sourceUrl: "https://media.example.test/bakery.jpg",
        },
      ],
    });
  });

  it("maps an event title and local start/end schedule", () => {
    expect(
      buildGoogleBusinessLocalPost(
        {
          topicType: "EVENT",
          eventTitle: "Tasting night",
          eventStart: "2027-03-05T18:30",
          eventEnd: "2027-03-05T21:00",
          callToActionType: "BOOK",
          callToActionUrl: "https://bakery.example.test/book",
        },
        { text: "Join us", media: [] }
      )
    ).toEqual({
      topicType: "EVENT",
      summary: "Join us",
      callToAction: {
        actionType: "BOOK",
        url: "https://bakery.example.test/book",
      },
      event: {
        title: "Tasting night",
        schedule: {
          startDate: { year: 2027, month: 3, day: 5 },
          startTime: { hours: 18, minutes: 30 },
          endDate: { year: 2027, month: 3, day: 5 },
          endTime: { hours: 21, minutes: 0 },
        },
      },
    });
  });

  it("maps offer coupon, redeem link and terms and never sends a button", () => {
    expect(
      buildGoogleBusinessLocalPost(
        {
          topicType: "OFFER",
          eventTitle: "10% off",
          eventStart: "2027-03-01T00:00",
          eventEnd: "2027-03-31T23:59",
          offerCouponCode: "SAVE10",
          offerRedeemUrl: "https://bakery.example.test/redeem",
          offerTerms: "One per customer.",
          callToActionType: "SHOP",
          callToActionUrl: "https://bakery.example.test/shop",
        },
        { text: "", media: [] }
      )
    ).toEqual({
      topicType: "OFFER",
      event: {
        title: "10% off",
        schedule: {
          startDate: { year: 2027, month: 3, day: 1 },
          startTime: { hours: 0, minutes: 0 },
          endDate: { year: 2027, month: 3, day: 31 },
          endTime: { hours: 23, minutes: 59 },
        },
      },
      offer: {
        couponCode: "SAVE10",
        redeemOnlineUrl: "https://bakery.example.test/redeem",
        termsConditions: "One per customer.",
      },
    });
  });

  it("sends the Call button without a link", () => {
    expect(
      buildGoogleBusinessLocalPost(
        { topicType: "STANDARD", callToActionType: "CALL" },
        { text: "Call to order", media: [] }
      ).callToAction
    ).toEqual({ actionType: "CALL" });
  });
});

describe("Business Profile settings validation", () => {
  const one = [{ text: "Hello" }];
  it.each([
    [
      { topicType: "STANDARD" } as const,
      [{ text: " " }],
      "Add a description for your Google Business Profile update",
    ],
    [
      { topicType: "EVENT", eventTitle: "Open day" } as const,
      one,
      "Add a start and end date and time for your event",
    ],
    [
      {
        topicType: "OFFER",
        eventTitle: "Sale",
        eventStart: "2027-01-02T10:00",
        eventEnd: "2027-01-02T09:00",
      } as const,
      one,
      "The offer must end after it starts",
    ],
    [
      {
        topicType: "OFFER",
        eventStart: "2027-01-02T10:00",
        eventEnd: "2027-01-03T10:00",
      } as const,
      one,
      "Add a title for your offer",
    ],
    [
      { topicType: "STANDARD", callToActionType: "ORDER" } as const,
      one,
      "Add a link for the button",
    ],
    [
      {
        topicType: "STANDARD",
        callToActionType: "CALL",
        callToActionUrl: "https://example.test",
      } as const,
      one,
      "The Call button uses the location's phone number; remove the button link",
    ],
    [
      { topicType: "STANDARD" } as const,
      [{ text: "One" }, { text: "Two" }],
      "Google Business Profile posts need exactly one segment",
    ],
  ])("rejects %j", (settings, segments, message) => {
    expect(validateGoogleBusinessContent(settings, segments)).toContain(
      message
    );
  });

  it("rejects definitively before any provider request", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const outcome = await publishOutcome(
      content({ topicType: "EVENT", eventTitle: "Open day" })
    );
    expect(outcome).toMatchObject({
      status: "FAILED",
      retryable: false,
      retrySafe: true,
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("ignores settings addressed to another connection", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const value = content({ topicType: "STANDARD" });
    value.providerSettings = {
      socialProviderId: "connection_other",
      type: "GOOGLE_BUSINESS",
      settings: { topicType: "STANDARD" },
    };
    expect(await publishOutcome(value)).toMatchObject({
      status: "FAILED",
      retrySafe: true,
      message: expect.stringContaining("Choose a valid post type"),
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fails definitively when the connection has no managing account", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(
      await publishOutcome(
        content({ topicType: "STANDARD" }),
        storeLayer(profile({ googleBusinessAccount: undefined }))
      )
    ).toMatchObject({ status: "FAILED", retrySafe: true });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("Business Profile media", () => {
  it("accepts one photo and rejects video or a second photo", () => {
    const photo = { mediaType: "IMAGE" as const, url: "https://m.test/a.jpg" };
    expect(googleBusinessRules.validate({ text: "x", media: [photo] })).toEqual(
      { valid: true, errors: [] }
    );
    expect(
      googleBusinessRules.validate({
        text: "x",
        media: [{ mediaType: "VIDEO", url: "https://m.test/a.mp4" }],
      }).errors
    ).toContain("Google Business Profile posts support photos only");
    expect(
      googleBusinessRules.validate({ text: "x", media: [photo, photo] }).errors
    ).toContain("Google Business Profile posts support one photo");
    expect(
      googleBusinessRules.validate({ text: "x".repeat(1501), media: [] }).valid
    ).toBe(false);
  });

  it("refuses video at the publisher boundary without calling the provider", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const outcome = await publishOutcome(
      content(
        { topicType: "STANDARD" },
        { media: [{ mediaType: "VIDEO", url: "https://m.test/a.mp4" }] }
      )
    );
    expect(outcome).toMatchObject({
      status: "FAILED",
      retrySafe: true,
      message: expect.stringContaining("Invalid media"),
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("Business Profile failure classification", () => {
  it.each([
    [400, "PUBLISH_REJECTED", false],
    [401, "TOKEN_EXPIRED", false],
    [403, "PUBLISH_REJECTED", false],
    [404, "PROFILE_NOT_FOUND", false],
    [429, "RATE_LIMITED", true],
    [500, "AMBIGUOUS_PUBLISH", false],
    [503, "AMBIGUOUS_PUBLISH", false],
  ])("maps HTTP %i to %s", (status, code, retryable) => {
    expect(classifyGoogleBusinessCreateFailure(status)).toMatchObject({
      code,
      retryable,
    });
  });

  it("marks a definite rejection retry-safe and keeps the provider reason", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { error: { code: 400, message: "Invalid event schedule" } },
            { status: 400 }
          )
        )
    );
    expect(
      await publishOutcome(content({ topicType: "STANDARD" }))
    ).toMatchObject({
      status: "FAILED",
      retryable: false,
      retrySafe: true,
      message: expect.stringContaining("Invalid event schedule"),
    });
  });

  it.each([
    [
      "a provider outage",
      () => Promise.resolve(new Response("", { status: 502 })),
    ],
    [
      "a lost response",
      () => Promise.reject(new Error(`socket hang up Bearer ${ACCESS}`)),
    ],
    [
      "an unreadable response",
      () => Promise.resolve(Response.json({ unexpected: true })),
    ],
  ])("treats %s as uncertain so retries cannot duplicate", async (_, respond) => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(respond));
    const outcome = await publishOutcome(content({ topicType: "STANDARD" }));
    expect(outcome).toMatchObject({
      status: "FAILED",
      retryable: false,
      retrySafe: false,
    });
    expect(JSON.stringify(outcome)).not.toContain(ACCESS);
  });

  it.each([
    "PROCESSING",
    "LOCAL_POST_STATE_UNSPECIFIED",
    "",
  ])("does not count %s as live without durable progress", async (state) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(created(state)));
    expect(
      await publishOutcome(content({ topicType: "STANDARD" }))
    ).toMatchObject({ status: "FAILED", retryable: false, retrySafe: false });
  });

  it("rejects a live receipt belonging to a different location", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          name: "accounts/111/locations/999/localPosts/333",
          state: "LIVE",
        })
      )
    );
    expect(
      await publishOutcome(content({ topicType: "STANDARD" }))
    ).toMatchObject({ status: "FAILED", retrySafe: false });
  });

  it("refuses to poll a mismatched location or recreate a malformed receipt", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    for (const name of [
      "accounts/111/locations/999/localPosts/333",
      "accounts/111/locations/222/localPosts/../333",
      "",
    ]) {
      const result = await runPublish(
        "GOOGLE_BUSINESS",
        {
          content: content({ topicType: "STANDARD" }),
          socialProviderId: "connection_gbp",
          providerState: { googleBusinessPost: name, googleBusinessPolls: 0 },
          persistProviderState: vi.fn(),
        },
        storeLayer()
      );
      expect(result).toMatchObject({ status: "FAILED", retrySafe: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("bounds repeated pending results and fails closed when checkpoint persistence fails", async () => {
    const fetcher = vi
      .fn()
      .mockImplementation(() => Promise.resolve(created("PROCESSING")));
    vi.stubGlobal("fetch", fetcher);
    const context = {
      content: content({ topicType: "STANDARD" }),
      socialProviderId: "connection_gbp",
    };
    const result = await runPublish(
      "GOOGLE_BUSINESS",
      {
        ...context,
        persistProviderState: vi
          .fn()
          .mockRejectedValue(new Error("lost lease")),
      },
      storeLayer()
    );
    expect(result).toMatchObject({ status: "FAILED", retrySafe: false });
    let providerState: Record<string, unknown> = {};
    const persistProviderState = async (state: Record<string, unknown>) => {
      providerState = state;
    };
    for (let attempt = 0; attempt < 20; attempt++) {
      const outcome = await runPublish(
        "GOOGLE_BUSINESS",
        { ...context, providerState, persistProviderState },
        storeLayer()
      );
      if (outcome.status === "CONTINUE") {
        continue;
      }
      expect(outcome).toMatchObject({ status: "FAILED", retrySafe: false });
      expect(
        fetcher.mock.calls.filter(([, init]) => init.method === "POST")
      ).toHaveLength(2);
      return;
    }
    throw new Error("Pending status polling never settled");
  });

  it("clears a pending receipt only after the exact post is rejected", async () => {
    const persistProviderState = vi.fn().mockResolvedValue(undefined);
    const ctx = {
      content: content({ topicType: "STANDARD" }),
      socialProviderId: "connection_gbp",
      providerState: {
        googleBusinessPost: "accounts/111/locations/222/localPosts/333",
        googleBusinessPolls: 0,
      },
      persistProviderState,
    };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          name: "accounts/111/locations/222/localPosts/999",
          state: "REJECTED",
        })
      )
      .mockResolvedValueOnce(created("REJECTED"));
    vi.stubGlobal("fetch", fetcher);
    expect(
      await runPublish("GOOGLE_BUSINESS", ctx, storeLayer())
    ).toMatchObject({ status: "FAILED", retrySafe: false });
    expect(persistProviderState).not.toHaveBeenCalled();
    expect(
      await runPublish("GOOGLE_BUSINESS", ctx, storeLayer())
    ).toMatchObject({ status: "FAILED", retrySafe: true });
    expect(persistProviderState).toHaveBeenCalledWith({});
  });

  it("treats a post rejected by content review as definite", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(created("REJECTED")));
    expect(
      await publishOutcome(content({ topicType: "STANDARD" }))
    ).toMatchObject({ status: "FAILED", retrySafe: true });
  });
});

describe("Business Profile OAuth and location selection", () => {
  const cipher = makeTokenCipher("local-unit-secret");
  const tokenResponse = (overrides: Record<string, unknown> = {}) =>
    Response.json({
      access_token: ACCESS,
      refresh_token: REFRESH,
      expires_in: 3599,
      scope: "https://www.googleapis.com/auth/business.manage",
      token_type: "Bearer",
      ...overrides,
    });
  const accounts = (names: string[], nextPageToken?: string) =>
    Response.json({
      accounts: names.map((name) => ({ name })),
      ...(nextPageToken ? { nextPageToken } : {}),
    });
  const locations = (
    items: { name: string; title: string; verified: boolean }[],
    nextPageToken?: string
  ) =>
    Response.json({
      locations: items.map((item) => ({
        name: item.name,
        title: item.title,
        storefrontAddress: { addressLines: ["1 Main St"], locality: "Austin" },
        metadata: { hasVoiceOfMerchant: item.verified },
      })),
      ...(nextPageToken ? { nextPageToken } : {}),
    });
  const callback = (store: ConnectionTemporaryStore, upsert = vi.fn()) =>
    googleBusinessAuth.handleCallback({
      tokenCipher: cipher,
      state: "signed-state",
      code: "auth-code",
      error: null,
      errorReason: null,
      userId: "u:user",
      upsert,
      temporaryStore: store,
    });

  it("requests the business-management grant with offline access", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "client");
    vi.stubEnv("GOOGLE_BUSINESS_CALLBACK_URL", "https://api.test/callback");
    const url = new URL(
      await googleBusinessAuth.getConnectUrl({ state: "signed-state" })
    );
    expect(url.origin + url.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth"
    );
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "client",
      redirect_uri: "https://api.test/callback",
      scope: "https://www.googleapis.com/auth/business.manage",
      access_type: "offline",
      prompt: "consent",
      state: "signed-state",
    });
  });

  it("discovers locations across accounts and pages, deduplicated with eligibility", async () => {
    const fetcher = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/v1/accounts") {
        return parsed.searchParams.get("pageToken")
          ? accounts(["accounts/2"])
          : accounts(["accounts/1"], "next");
      }
      if (parsed.pathname === "/v1/accounts/1/locations") {
        return parsed.searchParams.get("pageToken")
          ? locations([
              { name: "locations/b", title: "Bakery B", verified: false },
            ])
          : locations(
              [{ name: "locations/a", title: "Bakery A", verified: true }],
              "more"
            );
      }
      return locations([
        { name: "locations/b", title: "Bakery B", verified: true },
        { name: "locations/c", title: "Cafe C", verified: false },
      ]);
    });
    vi.stubGlobal("fetch", fetcher);
    await expect(discoverGoogleBusinessLocations(ACCESS)).resolves.toEqual([
      {
        id: "locations/a",
        account: "accounts/1",
        title: "Bakery A",
        address: "1 Main St, Austin",
        eligible: true,
      },
      {
        id: "locations/b",
        account: "accounts/2",
        title: "Bakery B",
        address: "1 Main St, Austin",
        eligible: true,
      },
      {
        id: "locations/c",
        account: "accounts/2",
        title: "Cafe C",
        address: "1 Main St, Austin",
        eligible: false,
      },
    ]);
    const locationCall = new URL(
      fetcher.mock.calls.find(([url]) => url.includes("/locations"))![0]
    );
    expect(locationCall.searchParams.get("readMask")).toBe(
      "name,title,storefrontAddress,metadata"
    );
  });

  it("stores an encrypted selection, lists no credentials and connects only verified locations", async () => {
    const memory = memoryStore();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(tokenResponse())
        .mockResolvedValueOnce(accounts(["accounts/1"]))
        .mockResolvedValueOnce(
          locations([
            { name: "locations/a", title: "Bakery A", verified: true },
            { name: "locations/z", title: "Unverified", verified: false },
          ])
        )
    );
    const response = await callback(memory.store);
    const location = new URL(
      response.headers.get("location") ?? "",
      "https://app.test"
    );
    expect(location.pathname).toBe("/google-business-location-select");
    expect(location.searchParams.get("state")).toBe("signed-state");
    const selectionId = location.searchParams.get("selection") ?? "";
    const [stored] = [...memory.values.values()];
    expect(stored).toBeDefined();
    expect(stored).not.toContain(ACCESS);
    expect(stored).not.toContain(REFRESH);

    const scope = {
      cipher,
      userId: "u:user",
      state: "signed-state",
      selectionId,
      temporaryStore: memory.store,
    };
    await expect(
      listStoredGoogleBusinessLocations({ ...scope, state: "another-attempt" })
    ).rejects.toThrow("expired");
    const listed = await listStoredGoogleBusinessLocations(scope);
    expect(listed.map((item) => item.id)).toEqual([
      "locations/a",
      "locations/z",
    ]);
    // The browser-facing listing must never carry credentials.
    expect(JSON.stringify(listed)).not.toContain(ACCESS);
    await expect(
      listStoredGoogleBusinessLocations({ ...scope, userId: "u:other" })
    ).rejects.toThrow("expired");

    const upsert = vi.fn().mockResolvedValue({ status: "created" });
    await expect(
      connectGoogleBusinessLocation({
        ...scope,
        targetId: "locations/z",
        upsert,
      })
    ).rejects.toThrow("Only verified");
    await expect(
      connectGoogleBusinessLocation({
        ...scope,
        targetId: "locations/a",
        upsert,
      })
    ).resolves.toEqual({
      status: "created",
      name: "Bakery A",
      profileId: "locations/a",
    });
    expect(upsert).toHaveBeenCalledWith({
      socialType: "GOOGLE_BUSINESS",
      accessToken: ACCESS,
      refreshToken: REFRESH,
      expiresIn: expect.any(Number),
      profileId: "locations/a",
      fullName: "Bakery A",
      metadata: {
        googleBusinessAccount: "accounts/1",
        googleBusinessAddress: "1 Main St, Austin",
      },
    });
    expect(memory.values.size).toBe(0);
  });

  it.each([
    [
      "a missing grant",
      [tokenResponse({ scope: "openid" })],
      "google_business_insufficient_permissions",
    ],
    [
      "missing offline access",
      [tokenResponse({ refresh_token: undefined })],
      "google_business_offline_access_missing",
    ],
    [
      "a blank offline token",
      [tokenResponse({ refresh_token: "  " })],
      "google_business_offline_access_missing",
    ],
    [
      "an expired access token",
      [tokenResponse({ expires_in: 0 })],
      "google_business_auth_failed",
    ],
    [
      "an unapproved API project",
      [tokenResponse(), new Response("", { status: 429 })],
      "google_business_api_unavailable",
    ],
    [
      "no manageable locations",
      [tokenResponse(), accounts([])],
      "google_business_no_locations",
    ],
  ])("explains %s without logging credentials", async (_, responses, error) => {
    const fetcher = vi.fn();
    for (const response of responses) {
      fetcher.mockResolvedValueOnce(response);
    }
    vi.stubGlobal("fetch", fetcher);
    const logged = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const memory = memoryStore();
    const response = await callback(memory.store);
    expect(
      new URL(
        response.headers.get("location") ?? "",
        "https://app.test"
      ).searchParams.get("error")
    ).toBe(error);
    expect(memory.values.size).toBe(0);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(ACCESS);
  });

  it.each([
    [400, "TOKEN_EXPIRED", false],
    [503, "API_ERROR", true],
  ])("classifies a refresh HTTP %i as %s", async (status, code, retryable) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status }))
    );
    const refresh = googleBusinessAuth.refreshToken!;
    const result = await Effect.runPromise(
      Effect.flip(refresh({ socialProviderId: "c", refreshToken: REFRESH }))
    );
    expect(result).toMatchObject({ code, retryable });
    expect(JSON.stringify(result)).not.toContain(REFRESH);
  });
});

describe("Business Profile destination changes", () => {
  it.each([
    { _id: "another" },
    { socialType: "YOUTUBE" },
    { googleBusinessAccount: "accounts/9" },
    { profileId: "locations/9" },
  ] as const)("stops when refresh reloads a different destination %j", async (change) => {
    let locked = false;
    const store = Layer.succeed(
      ConnectionStore,
      ConnectionStore.of({
        getSocialProviderWithDecryptedTokens: () =>
          Effect.succeed(locked ? profile(change) : profile({ expiresIn: 0 })),
        updateSocialProvider: () => Effect.void,
        withTokenRefreshLock: (_, refresh) => {
          locked = true;
          return refresh;
        },
      })
    );
    const request = vi.fn().mockResolvedValue(created());
    vi.stubGlobal("fetch", request);
    expect(
      await publishOutcome(content({ topicType: "STANDARD" }), store)
    ).toMatchObject({ status: "FAILED" });
    expect(locked).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });
  it.each([
    undefined,
    " ",
    "file:///photo",
    "https://secret@example.test/photo",
  ])("rejects an invalid photo URL (%#) before creating a text-only update", async (url) => {
    const request = vi.fn().mockResolvedValue(created());
    vi.stubGlobal("fetch", request);
    const input = content(
      { topicType: "STANDARD" },
      { media: [{ mediaType: "IMAGE", url }] }
    );
    expect(await publishOutcome(input)).toMatchObject({
      status: "FAILED",
      retrySafe: true,
    });
    expect(request).not.toHaveBeenCalled();
  });
  it("saves processing ownership and refuses to attach it to a different post at the same location", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(created("PROCESSING"))
      .mockResolvedValueOnce(created());
    vi.stubGlobal("fetch", request);
    const persist = vi.fn(async (_state: Record<string, unknown>) => undefined);
    const input = content({ topicType: "STANDARD" });
    const ctx = {
      socialProviderId: "connection_gbp",
      content: input,
      persistProviderState: persist,
    };
    expect(
      await runPublish("GOOGLE_BUSINESS", ctx, storeLayer())
    ).toMatchObject({ status: "CONTINUE" });
    const state = persist.mock.calls[0]?.[0];
    expect(state).toMatchObject({
      googleBusinessTarget: {
        postId: "post_gbp",
        connectionId: "connection_gbp",
        topicType: "STANDARD",
      },
    });
    const other = {
      ...ctx,
      content: { ...input, postId: "another" },
      providerState: state,
    };
    expect(
      await runPublish("GOOGLE_BUSINESS", other, storeLayer())
    ).toMatchObject({ status: "FAILED", retrySafe: false });
    expect(request).toHaveBeenCalledOnce();
  });
});
