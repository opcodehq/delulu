import { makeTokenCipher } from "@delulu/core";
import axios from "axios";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectionStore } from "../../services/connection-store";
import { linkedinAuth } from "./auth";
import { LINKEDIN_VERSION } from "./constants";
import { linkedinPublisher } from "./publish";
import {
  connectLinkedInTarget,
  discoverLinkedInOrganizations,
  listStoredLinkedInTargets,
  storeLinkedInTargets,
} from "./targets";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("LinkedIn current API contract", () => {
  it("keeps an authorized Page selectable when its display metadata is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            elements: [
              {
                organization: "urn:li:organization:123",
                role: "ADMINISTRATOR",
                state: "APPROVED",
              },
            ],
          })
        )
        .mockResolvedValueOnce(new Response(null, { status: 403 }))
    );
    await expect(discoverLinkedInOrganizations("access")).resolves.toEqual([
      {
        id: "urn:li:organization:123",
        name: "LinkedIn Page 123",
        type: "organization",
      },
    ]);
  });
  it("requests current member and organization publishing scopes", async () => {
    vi.stubEnv("LINKEDIN_CLIENT_ID", "client");
    vi.stubEnv("LINKEDIN_CALLBACK_URL", "https://app.test/callback");

    const url = new URL(
      await linkedinAuth.getConnectUrl({ state: "signed-state" })
    );

    expect(LINKEDIN_VERSION).toBe("202607");
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([
      "openid",
      "profile",
      "w_member_social",
      "rw_organization_admin",
      "w_organization_social",
    ]);
    expect(url.searchParams.get("state")).toBe("signed-state");
  });

  it("discovers only approved Pages with publishing roles", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              elements: [
                {
                  organizationTarget: "urn:li:organization:123",
                  role: "CONTENT_ADMINISTRATOR",
                  state: "APPROVED",
                },
                {
                  organizationTarget: "urn:li:organization:999",
                  role: "ANALYST",
                  state: "APPROVED",
                },
              ],
              paging: { links: [] },
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              id: 123,
              localizedName: "Example Page",
              vanityName: "example-page",
            }),
            { status: 200 }
          )
        )
    );

    await expect(discoverLinkedInOrganizations("access")).resolves.toEqual([
      {
        id: "urn:li:organization:123",
        name: "Example Page",
        username: "example-page",
        type: "organization",
      },
    ]);
  });

  it("stops organization ACL discovery when LinkedIn repeats a page", async () => {
    const firstPage =
      "https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&state=APPROVED&count=100&start=0";
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          elements: [],
          paging: { links: [{ rel: "next", href: firstPage }] },
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(discoverLinkedInOrganizations("access")).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    "https://untrusted.test/next",
    "http://api.linkedin.com/next",
    "//untrusted.test/next",
  ])("never forwards credentials to pagination origin %s", async (href) => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        elements: [],
        paging: { links: [{ rel: "next", href }] },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(discoverLinkedInOrganizations("access")).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
  });

  it("follows relative LinkedIn pagination links", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          elements: [],
          paging: {
            links: [{ rel: "next", href: "/rest/organizationAcls?start=100" }],
          },
        })
      )
      .mockResolvedValueOnce(Response.json({ elements: [] }));
    vi.stubGlobal("fetch", fetchMock);
    await discoverLinkedInOrganizations("access");
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "https://api.linkedin.com/rest/organizationAcls?start=100"
    );
  });

  it("uses the injected cipher for both writing and reading temporary credentials", async () => {
    vi.stubEnv("ENCRYPTION_SECRET", "");
    const values = new Map<string, string>();
    const temporaryStore = {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => {
        values.set(key, value);
      },
      delete: async (key: string) => {
        values.delete(key);
      },
    };
    const cipher = makeTokenCipher("runtime-specific-secret");
    const selectionId = await storeLinkedInTargets({
      state: "signed-state",
      cipher,
      userId: "user",
      temporaryStore,
      targets: [
        {
          id: "member",
          name: "Member",
          type: "member",
          accessToken: "sensitive-token",
        },
      ],
    });
    expect([...values.values()][0]).not.toContain("sensitive-token");
    await expect(
      listStoredLinkedInTargets({
        cipher,
        userId: "user",
        temporaryStore,
        selectionId,
        state: "another-attempt",
      })
    ).rejects.toThrow("expired");
    await expect(
      listStoredLinkedInTargets({
        state: "signed-state",
        cipher,
        userId: "user",
        temporaryStore,
        selectionId,
      })
    ).resolves.toEqual([
      { id: "member", name: "Member", type: "member", username: undefined },
    ]);
    await expect(
      listStoredLinkedInTargets({
        state: "signed-state",
        cipher: makeTokenCipher(""),
        userId: "user",
        temporaryStore,
        selectionId,
      })
    ).rejects.toThrow();
  });

  it("persists OIDC userinfo and partner refresh tokens when returned", async () => {
    vi.stubEnv("LINKEDIN_CLIENT_ID", "client");
    vi.stubEnv("LINKEDIN_CLIENT_SECRET", "secret");
    vi.stubEnv("LINKEDIN_CALLBACK_URL", "https://app.test/callback");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              access_token: "access",
              expires_in: 3600,
              refresh_token: "refresh",
              refresh_token_expires_in: 7200,
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              sub: "member_1",
              name: "Test Member",
              picture: "https://media.example.test/profile.jpg",
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ elements: [], paging: { links: [] } }),
            {
              status: 200,
            }
          )
        )
    );
    const upsert = vi.fn().mockResolvedValue({ status: "created" });
    const values = new Map<string, string>();
    const temporaryStore = {
      get: vi.fn(async (key: string) => values.get(key) ?? null),
      put: vi.fn(async (key: string, value: string) => {
        values.set(key, value);
      }),
      delete: vi.fn(async (key: string) => {
        values.delete(key);
      }),
    };
    const cipher = makeTokenCipher("injected test secret");
    const before = Date.now();
    const response = await linkedinAuth.handleCallback({
      tokenCipher: cipher,
      code: "authorization-code",
      error: null,
      errorReason: null,
      state: "signed-state",
      userId: "user_1",
      upsert,
      temporaryStore,
    });
    const location = new URL(response.headers.get("Location") ?? "");
    expect(location.pathname).toBe("/linkedin-account-select");
    expect(upsert).not.toHaveBeenCalled();
    await connectLinkedInTarget({
      state: "signed-state",
      cipher,
      userId: "user_1",
      selectionId: location.searchParams.get("selection") ?? "",
      targetId: "member_1",
      temporaryStore,
      upsert,
    });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        socialType: "LINKEDIN",
        profileId: "member_1",
        fullName: "Test Member",
        profileImage: "https://media.example.test/profile.jpg",
        accessToken: "access",
        refreshToken: "refresh",
        refreshTokenExpiresIn: expect.any(Number),
      })
    );
    expect(vi.mocked(fetch).mock.calls[1]?.[0]).toBe(
      "https://api.linkedin.com/v2/userinfo"
    );
    expect(upsert.mock.calls[0]?.[0].expiresIn).toBeGreaterThanOrEqual(
      before + 3_600_000
    );
    expect(
      upsert.mock.calls[0]?.[0].refreshTokenExpiresIn
    ).toBeGreaterThanOrEqual(before + 7_200_000);
  });

  it("keeps personal connection available when Page discovery fails", async () => {
    vi.stubEnv("LINKEDIN_CLIENT_ID", "client");
    vi.stubEnv("LINKEDIN_CLIENT_SECRET", "secret");
    vi.stubEnv("LINKEDIN_CALLBACK_URL", "https://app.test/callback");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ access_token: "access", expires_in: 3600 }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ sub: "member_1", name: "Test Member" }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(new Response("Unavailable", { status: 503 }))
    );
    const upsert = vi.fn().mockResolvedValue({ status: "created" });

    const response = await linkedinAuth.handleCallback({
      tokenCipher: makeTokenCipher("injected test secret"),
      code: "authorization-code",
      error: null,
      errorReason: null,
      state: "signed-state",
      userId: "user_1",
      upsert,
      temporaryStore: {
        get: vi.fn().mockResolvedValue(null),
        put: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(undefined),
      },
    });

    expect(upsert).not.toHaveBeenCalled();
    expect(new URL(response.headers.get("Location") ?? "").pathname).toBe(
      "/linkedin-account-select"
    );
    expect(
      new URL(response.headers.get("Location") ?? "").searchParams.get("pages")
    ).toBe("unavailable");
  });

  it("offers the member and managed Pages before persisting a target", async () => {
    vi.stubEnv("LINKEDIN_CLIENT_ID", "client");
    vi.stubEnv("LINKEDIN_CLIENT_SECRET", "secret");
    vi.stubEnv("LINKEDIN_CALLBACK_URL", "https://app.test/callback");
    vi.stubEnv("ENCRYPTION_SECRET", "a stable test secret");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ access_token: "access", expires_in: 3600 }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ sub: "member_1", name: "Test Member" }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              elements: [
                {
                  organizationTarget: "urn:li:organization:123",
                  role: "ADMINISTRATOR",
                  state: "APPROVED",
                },
              ],
              paging: { links: [] },
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ id: 123, localizedName: "Example Page" }),
            { status: 200 }
          )
        )
    );
    const put = vi.fn().mockResolvedValue(undefined);
    const upsert = vi.fn();

    const response = await linkedinAuth.handleCallback({
      tokenCipher: makeTokenCipher("injected test secret"),
      code: "authorization-code",
      error: null,
      errorReason: null,
      state: "signed-state",
      userId: "user_1",
      upsert,
      temporaryStore: {
        get: vi.fn().mockResolvedValue(null),
        put,
        delete: vi.fn().mockResolvedValue(undefined),
      },
    });

    const location = new URL(response.headers.get("Location") ?? "");
    expect(location.pathname).toBe("/linkedin-account-select");
    expect(location.searchParams.get("state")).toBe("signed-state");
    expect(location.searchParams.get("selection")).toBeTruthy();
    expect(put).toHaveBeenCalledOnce();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("persists the selected Page with its organization author type", async () => {
    vi.stubEnv("ENCRYPTION_SECRET", "a stable test secret");
    const values = new Map<string, string>();
    const temporaryStore = {
      get: vi.fn(async (key: string) => values.get(key) ?? null),
      put: vi.fn(async (key: string, value: string) => {
        values.set(key, value);
      }),
      delete: vi.fn(async (key: string) => {
        values.delete(key);
      }),
    };
    const selectionId = await storeLinkedInTargets({
      state: "signed-state",
      cipher: makeTokenCipher("injected test secret"),
      userId: "user_1",
      temporaryStore,
      targets: [
        {
          id: "urn:li:organization:123",
          name: "Example Page",
          username: "example-page",
          type: "organization",
          accessToken: "access",
        },
      ],
    });
    const upsert = vi.fn().mockResolvedValue({ status: "created" });

    await expect(
      connectLinkedInTarget({
        state: "signed-state",
        cipher: makeTokenCipher("injected test secret"),
        userId: "user_1",
        selectionId,
        targetId: "urn:li:organization:123",
        temporaryStore,
        upsert,
      })
    ).resolves.toEqual({
      status: "created",
      name: "Example Page",
      profileId: "urn:li:organization:123",
    });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        profileId: "urn:li:organization:123",
        metadata: { linkedinTargetType: "organization" },
      })
    );
    expect(values.size).toBe(0);
  });

  it("publishes through the Posts API as an organization connection", async () => {
    const Store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_linkedin_page",
          socialType: "LINKEDIN" as const,
          accessToken: "current-access",
          profileId: "urn:li:organization:123",
          username: "example-page",
          linkedinTargetType: "organization" as const,
        }),
      updateSocialProvider: () => Effect.void,
    });
    const post = vi.spyOn(axios, "post").mockResolvedValue({
      status: 201,
      headers: { "x-restli-id": "urn:li:share:101" },
      data: {},
    });

    await Effect.runPromise(
      linkedinPublisher
        .publish({
          socialProviderId: "connection_linkedin_page",
          content: {
            postId: "post_page",
            socialProviderId: "connection_linkedin_page",
            content: [
              {
                order: 0,
                name: "Post",
                text: "Hello from the Page\n#Launch! https://example.test/#section",
                tags: [],
                media: [],
              },
            ],
          },
        })
        .pipe(Effect.provide(Store))
    );

    expect(post.mock.calls[0]?.[0]).toBe("https://api.linkedin.com/rest/posts");
    expect(post.mock.calls[0]?.[1]).toMatchObject({
      author: "urn:li:organization:123",
      commentary:
        "Hello from the Page\n{hashtag|\\#|Launch}! https://example.test/\\#section",
    });
  });

  it("refreshes and persists an expiring partner token before publishing", async () => {
    vi.stubEnv("LINKEDIN_CLIENT_ID", "client");
    vi.stubEnv("LINKEDIN_CLIENT_SECRET", "secret");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            access_token: "fresh-access",
            expires_in: 3600,
            refresh_token: "fresh-refresh",
            refresh_token_expires_in: 7200,
          }),
          { status: 200 }
        )
      )
    );
    const update = vi.fn(() => Effect.void);
    const Store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_linkedin",
          socialType: "LINKEDIN" as const,
          accessToken: "stale-access",
          refreshToken: "current-refresh",
          expiresIn: Date.now() + 30_000,
          profileId: "member_1",
          username: "test-member",
        }),
      updateSocialProvider: update,
    });
    const post = vi.spyOn(axios, "post").mockResolvedValue({
      status: 201,
      headers: { "x-restli-id": "urn:li:share:1" },
      data: {},
    });

    const result = await Effect.runPromise(
      linkedinPublisher
        .publish({
          socialProviderId: "connection_linkedin",
          content: {
            postId: "post_1",
            socialProviderId: "connection_linkedin",
            content: [
              {
                order: 0,
                name: "Post",
                text: "Hello LinkedIn",
                tags: [],
                media: [],
              },
            ],
          },
        })
        .pipe(Effect.provide(Store))
    );

    expect(result.platformPostId).toBe("urn:li:share:1");
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        socialProviderId: "connection_linkedin",
        accessToken: "fresh-access",
        refreshToken: "fresh-refresh",
      })
    );
    expect(
      (post.mock.calls[0]?.[2]?.headers as Record<string, string> | undefined)
        ?.Authorization
    ).toBe("Bearer fresh-access");
  });

  it.each([
    "active",
    "revoked",
    "revoked image",
  ])("checks access before streaming images and documents (%s)", async (access) => {
    const image = access === "revoked image";
    const Store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_linkedin",
          socialType: "LINKEDIN" as const,
          accessToken: "current-access",
          expiresIn: Date.now() + 12 * 60 * 60 * 1000,
          profileId: "member_1",
          username: "test-member",
        }),
      updateSocialProvider: () => Effect.void,
    });
    const get = vi
      .spyOn(axios, "get")
      .mockResolvedValueOnce({ data: { status: "AVAILABLE" } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        String(url).includes("www.linkedin.com/dms-uploads")
          ? new Response(null, { status: 201 })
          : new Response("media", { headers: { "content-length": "5" } })
      )
    );
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({
        data: {
          value: {
            uploadUrl: "https://www.linkedin.com/dms-uploads/document",
            ...(image
              ? { image: "urn:li:image:cover" }
              : { document: "urn:li:document:doc_1" }),
          },
        },
      })
      .mockResolvedValueOnce({
        status: 201,
        headers: { "x-restli-id": "urn:li:share:102" },
        data: {},
      });

    const publishing = Effect.runPromise(
      linkedinPublisher
        .publish({
          isPublishActive: async () =>
            access === "active" || post.mock.calls.length === 0,
          socialProviderId: "connection_linkedin",
          content: {
            postId: "post_document",
            socialProviderId: "connection_linkedin",
            content: [
              {
                order: 0,
                name: "Document",
                text: "Document post",
                title: "  Quarterly results  ",
                tags: [],
                media: [
                  {
                    mediaType: image ? "IMAGE" : "DOCUMENT",
                    url: image
                      ? "https://media.example.test/cover.jpg"
                      : "https://media.example.test/deck.pptx",
                    altText: "Quarterly deck",
                  },
                ],
              },
            ],
          },
        })
        .pipe(Effect.provide(Store))
    );

    if (access !== "active") {
      await expect(publishing).rejects.toMatchObject({
        code: "PROFILE_NOT_FOUND",
      });
      expect(post).toHaveBeenCalledTimes(1);
      expect(get).not.toHaveBeenCalled();
      expect(
        vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "PUT")
      ).toBe(false);
      return;
    }
    await publishing;
    expect(get.mock.calls[0]?.[0]).toBe(
      "https://api.linkedin.com/rest/documents/urn%3Ali%3Adocument%3Adoc_1"
    );
    expect(post.mock.calls[1]?.[0]).toBe("https://api.linkedin.com/rest/posts");
    expect(post.mock.calls[1]?.[1]).toMatchObject({
      content: {
        media: { title: "Quarterly results", id: "urn:li:document:doc_1" },
      },
    });
  });

  it.each([
    {
      uploadUrl: "https://other.example.test/dms-uploads/1",
      image: "urn:li:image:1",
    },
    {
      uploadUrl: "https://www.linkedin.com/dms-uploads/1",
      image: "urn:li:document:1",
    },
  ])("rejects malformed LinkedIn thumbnail registration %j before transferring media", async (value) => {
    const post = vi.spyOn(axios, "post").mockResolvedValue({ data: { value } });
    vi.stubGlobal("fetch", vi.fn());
    const store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "member",
          socialType: "LINKEDIN" as const,
          accessToken: "member-token",
          profileId: "person",
          username: "name",
        }),
      updateSocialProvider: () => Effect.void,
    });
    const publish = linkedinPublisher
      .publish({
        socialProviderId: "member",
        content: {
          socialProviderId: "member",
          postId: "post",
          providerSettings: {
            type: "LINKEDIN",
            socialProviderId: "member",
            settings: {
              visibility: "PUBLIC",
              card: { uri: "https://example.test", title: "Article" },
            },
          },
          content: [
            {
              name: "Card",
              order: 0,
              text: "News",
              tags: [],
              media: [
                {
                  mediaType: "IMAGE",
                  url: "https://media.example.test/cover.jpg",
                },
              ],
            },
          ],
        },
      })
      .pipe(Effect.provide(store));
    await expect(Effect.runPromise(publish)).rejects.toThrow(
      "Invalid image upload instructions"
    );
    expect(post).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [1, "image"],
    [2, "image"],
    [20, "image"],
    [21, "image"],
    [1, "article"],
    [2, "article"],
    [0, "poll"],
    [1, "poll"],
    [0, "reshare"],
    [1, "reshare"],
    [0, "self"],
    [1, "stale-mention"],
    [1, "mention"],
  ] as const)("checks a member post with %i images and format %s", async (count, format) => {
    const article = format === "article";
    const mentions =
      format === "mention" || format === "stale-mention"
        ? [
            {
              start: 0,
              name: format === "mention" ? "Image" : "Other",
              urn: "urn:li:organization:42",
            },
          ]
        : undefined;
    const reshareOf =
      format === "reshare"
        ? "urn:li:ugcPost:456"
        : format === "self"
          ? "urn:li:share:103"
          : undefined;
    const poll =
      format === "poll"
        ? {
            question: "Which day?",
            options: ["Monday", "Tuesday"],
            duration: "SEVEN_DAYS" as const,
          }
        : undefined;
    const card = {
      uri: "https://example.test/news?a=1",
      title: "Research & development",
      description: "Summary",
    };
    const Store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_linkedin",
          socialType: "LINKEDIN" as const,
          accessToken: "current-access",
          profileId: "member_1",
          username: "test-member",
        }),
      updateSocialProvider: () => Effect.void,
    });
    vi.spyOn(axios, "get").mockResolvedValue({ data: Buffer.from("image") });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        String(url).includes("www.linkedin.com/dms-uploads")
          ? new Response(null, { status: 201 })
          : new Response("media", { headers: { "content-length": "5" } })
      )
    );
    const post = vi.spyOn(axios, "post");
    for (let n = 1; n <= count; n++) {
      post.mockResolvedValueOnce({
        data: {
          value: {
            uploadUrl: `https://www.linkedin.com/dms-uploads/image${n}`,
            image: `urn:li:image:image_${n}`,
          },
        },
      });
    }
    post.mockResolvedValueOnce({
      status: 201,
      headers: { "x-restli-id": "urn:li:share:103" },
      data: {},
    });
    const publish = linkedinPublisher
      .publish({
        socialProviderId: "connection_linkedin",
        content: {
          postId: "post_image",
          providerSettings: {
            type: "LINKEDIN",
            socialProviderId: "connection_linkedin",
            settings: {
              visibility: "CONNECTIONS",
              disableResharing: true,
              ...(article ? { card } : {}),
              ...(poll ? { poll } : {}),
              ...(reshareOf ? { reshareOf } : {}),
              ...(mentions ? { mentions } : {}),
            },
          },
          socialProviderId: "connection_linkedin",
          content: [
            {
              order: 0,
              name: "Image",
              text: "Image post #Café_2026, #東京",
              tags: [],
              media: Array.from({ length: count }, (_, i) => ({
                mediaType: "IMAGE" as const,
                url: `https://media.example.test/${i}.jpg`,
                altText: i === 1 ? undefined : `Photo ${i + 1}`,
              })),
            },
          ],
        },
      })
      .pipe(Effect.provide(Store));

    if (format === "stale-mention") {
      await expect(Effect.runPromise(publish)).rejects.toThrow(
        "no longer matches"
      );
      expect(post).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      return;
    }
    if (format === "self") {
      await expect(Effect.runPromise(publish)).rejects.toThrow();
      expect(post).toHaveBeenCalledOnce();
      return;
    }
    if ((poll || reshareOf) && count > 0) {
      await expect(Effect.runPromise(publish)).rejects.toThrow("attachments");
      expect(post).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      return;
    }
    if (article && count > 1) {
      await expect(Effect.runPromise(publish)).rejects.toThrow(
        "one optional image"
      );
      expect(post).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      return;
    }
    if (count > 20) {
      await expect(Effect.runPromise(publish)).rejects.toThrow("at most 20");
      expect(post).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      return;
    }
    await Effect.runPromise(publish);
    const images = Array.from({ length: count }, (_, i) => ({
      id: `urn:li:image:image_${i + 1}`,
      ...(i === 1 ? {} : { altText: `Photo ${i + 1}` }),
    }));
    const payload = post.mock.calls[count][1];
    expect(payload).toMatchObject({
      visibility: "CONNECTIONS",
      isReshareDisabledByAuthor: true,
      author: "urn:li:person:member_1",
      commentary: mentions
        ? "@[Image](urn:li:organization:42) post {hashtag|\\#|Café\\_2026}, {hashtag|\\#|東京}"
        : "Image post {hashtag|\\#|Café\\_2026}, {hashtag|\\#|東京}",
    });
    if (reshareOf) {
      expect(payload).toHaveProperty("reshareContext", { parent: reshareOf });
      expect(payload).not.toHaveProperty("content");
      expect(post).toHaveBeenCalledOnce();
      return;
    }
    if (poll) {
      expect(payload).toHaveProperty("content", {
        poll: {
          question: "Which day?",
          options: [{ text: "Monday" }, { text: "Tuesday" }],
          settings: { duration: "SEVEN_DAYS" },
        },
      });
      expect(post).toHaveBeenCalledOnce();
      return;
    }
    expect(payload).toHaveProperty(
      "content",
      article
        ? {
            article: {
              source: card.uri,
              title: card.title,
              description: card.description,
              thumbnail: images[0]!.id,
              thumbnailAltText: "Photo 1",
            },
          }
        : count === 1
          ? { media: images[0] }
          : { multiImage: { images } }
    );
  });

  it.each([
    "LOGGED_IN",
    "CONNECTIONS",
  ] as const)("never widens a %s Page audience to public", async (visibility) => {
    const Store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "page",
          socialType: "LINKEDIN" as const,
          profileId: "123",
          linkedinTargetType: "organization" as const,
          accessToken: "current",
        }),
      updateSocialProvider: () => Effect.void,
    });
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("unexpected request"));
    await expect(
      Effect.runPromise(
        linkedinPublisher
          .publish({
            socialProviderId: "page",
            content: {
              postId: "restricted",
              socialProviderId: "page",
              providerSettings: {
                type: "LINKEDIN",
                socialProviderId: "page",
                settings: { visibility },
              },
              content: [
                {
                  order: 0,
                  name: "post",
                  text: "Private",
                  tags: [],
                  media: [
                    {
                      mediaType: "IMAGE",
                      url: "https://media.test/picture.jpg",
                    },
                  ],
                },
              ],
            },
          })
          .pipe(Effect.provide(Store))
      )
    ).rejects.toMatchObject({ code: "PUBLISH_REJECTED" });
    expect(post).not.toHaveBeenCalled();
  });
  it.each([
    { headers: {}, data: {} },
    { headers: {}, data: { id: "urn:li:share:22" } },
    {
      headers: { "x-restli-id": "urn:li:share:123" },
      data: { visibility: "LOGGED_IN" },
    },
    { headers: { "x-restli-id": "urn:li:image:123" }, data: {} },
    { headers: { "x-restli-id": "urn:li:share:123/redirect" }, data: {} },
    {
      headers: { "x-restli-id": "urn:li:share:123" },
      data: { id: "urn:li:share:124" },
    },
    {
      headers: { "x-restli-id": "urn:li:share:123" },
      data: { author: "urn:li:organization:12" },
    },
    { headers: { "x-restli-id": "urn:li:share:123" }, data: {}, status: 202 },
  ])("requires a matching LinkedIn create receipt %j", async (response) => {
    const Store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_linkedin",
          socialType: "LINKEDIN" as const,
          accessToken: "current-access",
          profileId: "member_1",
          username: "test-member",
        }),
      updateSocialProvider: () => Effect.void,
    });
    vi.spyOn(axios, "post").mockResolvedValue({ status: 201, ...response });

    await expect(
      Effect.runPromise(
        linkedinPublisher
          .publish({
            socialProviderId: "connection_linkedin",
            content: {
              postId: "post_missing_id",
              socialProviderId: "connection_linkedin",
              content: [
                {
                  order: 0,
                  name: "Post",
                  text: "No ID",
                  tags: [],
                  media: [],
                },
              ],
            },
          })
          .pipe(Effect.provide(Store))
      )
    ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
  });
});

it("keeps member reporting opt-in and gated on app approval", () => {
  const scope = (includeInsights: boolean) =>
    new URL(
      String(linkedinAuth.getConnectUrl({ includeInsights }))
    ).searchParams
      .get("scope")
      ?.split(" ");
  vi.stubEnv("LINKEDIN_MEMBER_ANALYTICS_ENABLED", "false");
  expect(scope(true)).not.toContain("r_member_postAnalytics");
  vi.stubEnv("LINKEDIN_MEMBER_ANALYTICS_ENABLED", "true");
  expect(scope(false)).not.toContain("r_member_postAnalytics");
  expect(scope(true)).toContain("r_member_postAnalytics");
  expect(scope(true)).toContain("rw_organization_admin");
});
