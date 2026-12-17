import { once } from "node:events";
import { createServer } from "node:http";
import { Effect, Exit, Redacted } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  exchangeTikTokAdsCode,
  getTikTokAdvertiserInfo,
  listTikTokAdGroups,
  listTikTokAds,
  listTikTokAdvertisers,
  listTikTokCampaigns,
  tiktokAdsAuthorizationUrl,
} from "./tiktok-ads";

const app = {
  appId: "7123456789012345678",
  secret: Redacted.make("tiktok-app-secret"),
  redirectUri: "https://app.example.test/api/ads/tiktok/callback",
};
const token = Redacted.make("tiktok-access-token");
const advertiserId = "7001234567890123456";

const run = Effect.runPromise;
const runExit = Effect.runPromiseExit;

afterEach(() => {
  vi.restoreAllMocks();
});

async function withTikTokApi(
  handler: (req: {
    method: string | undefined;
    url: URL;
    accessToken: string | string[] | undefined;
    body: unknown;
  }) => { status?: number; payload: unknown },
  fn: () => Promise<void>
) {
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
    }
    const result = handler({
      method: req.method,
      url: new URL(req.url ?? "/", "https://business-api.tiktok.com"),
      accessToken: req.headers["access-token"],
      body: raw ? JSON.parse(raw) : undefined,
    });
    res.statusCode = result.status ?? 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(result.payload));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Missing loopback address");
  }
  const send = globalThis.fetch;
  const spy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((input, init) => {
      const url = new URL(String(input));
      if (url.origin !== "https://business-api.tiktok.com") {
        throw new Error(`Unexpected host: ${url.origin}`);
      }
      return send(
        `http://127.0.0.1:${address.port}${url.pathname}${url.search}`,
        init
      );
    });
  try {
    await fn();
  } finally {
    spy.mockRestore();
    server.close();
  }
}

describe("TikTok Ads client", () => {
  it("builds a clean HTTPS authorization URL without leaking the app secret", () => {
    const built = new URL(tiktokAdsAuthorizationUrl(app, "state-123"));
    expect(built.origin + built.pathname).toBe(
      "https://business-api.tiktok.com/portal/auth"
    );
    expect(built.searchParams.get("app_id")).toBe(app.appId);
    expect(built.searchParams.get("state")).toBe("state-123");
    expect(built.searchParams.get("redirect_uri")).toBe(app.redirectUri);
    expect(built.href).not.toContain("tiktok-app-secret");

    expect(() =>
      tiktokAdsAuthorizationUrl(
        { ...app, redirectUri: "http://insecure.test/cb" },
        "state-123"
      )
    ).toThrow("Invalid TikTok Ads authorization parameters");
    expect(() => tiktokAdsAuthorizationUrl(app, "   ")).toThrow(
      "Invalid TikTok Ads authorization parameters"
    );
  });

  it("exchanges auth codes, discovers advertisers, and reads advertiser metadata", async () => {
    const calls: {
      method: string | undefined;
      pathname: string;
      accessToken: string | string[] | undefined;
      body: unknown;
      searchParams: Record<string, string>;
    }[] = [];

    const replies = [
      {
        payload: {
          code: 0,
          data: {
            access_token: "fresh-token",
            advertiser_ids: [advertiserId, advertiserId, "7009999999999999999"],
            scope: [1, 2],
          },
        },
      },
      {
        payload: {
          code: 0,
          data: {
            list: [
              { advertiser_id: advertiserId, advertiser_name: "Acme Main" },
              {
                advertiser_id: "7009999999999999999",
                advertiser_name: "Acme EU",
              },
            ],
          },
        },
      },
      {
        payload: {
          code: 0,
          data: {
            list: [
              {
                advertiser_id: advertiserId,
                name: "Acme Main",
                currency: "USD",
                timezone: "America/Los_Angeles",
                status: "STATUS_ENABLE",
              },
            ],
          },
        },
      },
    ];

    await withTikTokApi(
      ({ method, url, accessToken, body }) => {
        calls.push({
          method,
          pathname: url.pathname,
          accessToken,
          body,
          searchParams: Object.fromEntries(url.searchParams.entries()),
        });
        const next = replies.shift();
        if (!next) {
          throw new Error("Unexpected request");
        }
        return next;
      },
      async () => {
        const exchanged = await run(exchangeTikTokAdsCode(app, "code-xyz"));
        expect(Redacted.value(exchanged.accessToken)).toBe("fresh-token");
        expect(exchanged.advertiserIds).toEqual([
          advertiserId,
          "7009999999999999999",
        ]);
        expect(exchanged.scope).toEqual([1, 2]);

        const advertisers = await run(
          listTikTokAdvertisers(app, exchanged.accessToken)
        );
        expect(advertisers).toEqual([
          { id: advertiserId, name: "Acme Main" },
          { id: "7009999999999999999", name: "Acme EU" },
        ]);

        const info = await run(
          getTikTokAdvertiserInfo(exchanged.accessToken, [advertiserId])
        );
        expect(info).toEqual([
          {
            id: advertiserId,
            name: "Acme Main",
            currency: "USD",
            timeZone: "America/Los_Angeles",
            status: "STATUS_ENABLE",
          },
        ]);
      }
    );

    expect(calls[0]).toMatchObject({
      method: "POST",
      pathname: "/open_api/v1.3/oauth2/access_token/",
      body: {
        app_id: app.appId,
        secret: "tiktok-app-secret",
        auth_code: "code-xyz",
      },
    });
    expect(calls[1]).toMatchObject({
      method: "GET",
      pathname: "/open_api/v1.3/oauth2/advertiser/get/",
      accessToken: "fresh-token",
    });
    expect(calls[2]).toMatchObject({
      method: "GET",
      pathname: "/open_api/v1.3/advertiser/info/",
      accessToken: "fresh-token",
      searchParams: {
        advertiser_ids: JSON.stringify([advertiserId]),
        fields: JSON.stringify([
          "advertiser_id",
          "name",
          "currency",
          "timezone",
          "status",
        ]),
      },
    });
  });

  it("lists campaigns, ad groups, and ads with strict boundary checks", async () => {
    const queries: Record<string, string>[] = [];
    const replies = [
      {
        payload: {
          code: 0,
          data: {
            list: [
              {
                advertiser_id: advertiserId,
                campaign_id: "111",
                campaign_name: "Launch Q4",
                objective_type: "TRAFFIC",
                operation_status: "ENABLE",
                secondary_status: "CAMPAIGN_STATUS_ENABLE",
                budget_mode: "BUDGET_MODE_DAY",
                budget: 50,
              },
            ],
            page_info: {
              page: 1,
              page_size: 100,
              total_number: 1,
              total_page: 1,
            },
          },
        },
      },
      {
        payload: {
          code: 0,
          data: {
            list: [
              {
                advertiser_id: advertiserId,
                campaign_id: "111",
                adgroup_id: "222",
                adgroup_name: "US Broad",
                operation_status: "ENABLE",
                secondary_status: "ADGROUP_STATUS_DELIVERY_OK",
                budget_mode: "BUDGET_MODE_DAY",
                budget: 25,
                optimization_goal: "CLICK",
                billing_event: "CPC",
              },
            ],
            page_info: {
              page: 1,
              page_size: 100,
              total_number: 1,
              total_page: 1,
            },
          },
        },
      },
      {
        payload: {
          code: 0,
          data: {
            list: [
              {
                advertiser_id: advertiserId,
                campaign_id: "111",
                adgroup_id: "222",
                ad_id: "333",
                ad_name: "Hero Video 1",
                operation_status: "ENABLE",
                secondary_status: "AD_STATUS_DELIVERY_OK",
                ad_format: "SINGLE_VIDEO",
              },
            ],
            page_info: {
              page: 1,
              page_size: 100,
              total_number: 1,
              total_page: 1,
            },
          },
        },
      },
    ];

    await withTikTokApi(
      ({ url }) => {
        queries.push(Object.fromEntries(url.searchParams.entries()));
        const next = replies.shift();
        if (!next) {
          throw new Error("Unexpected request");
        }
        return next;
      },
      async () => {
        const campaigns = await run(listTikTokCampaigns(token, advertiserId));
        expect(campaigns).toEqual({
          items: [
            {
              id: "111",
              advertiserId,
              name: "Launch Q4",
              objective: "TRAFFIC",
              status: "ENABLE",
              secondaryStatus: "CAMPAIGN_STATUS_ENABLE",
              budgetMode: "BUDGET_MODE_DAY",
              budget: 50,
            },
          ],
          page: 1,
          total: 1,
          hasMore: false,
        });

        const adGroups = await run(
          listTikTokAdGroups(token, advertiserId, { campaignId: "111" })
        );
        expect(adGroups.items[0]).toMatchObject({
          id: "222",
          campaignId: "111",
          optimizationGoal: "CLICK",
          billingEvent: "CPC",
        });

        const ads = await run(
          listTikTokAds(token, advertiserId, {
            campaignId: "111",
            adGroupId: "222",
          })
        );
        expect(ads.items[0]).toMatchObject({
          id: "333",
          adGroupId: "222",
          campaignId: "111",
          adFormat: "SINGLE_VIDEO",
        });
      }
    );

    expect(queries[1]?.filtering).toBe(
      JSON.stringify({ campaign_ids: ["111"] })
    );
    expect(queries[2]?.filtering).toBe(
      JSON.stringify({ campaign_ids: ["111"], adgroup_ids: ["222"] })
    );
  });

  it("fails closed on auth revocation, foreign accounts, and malformed pagination", async () => {
    await withTikTokApi(
      () => ({
        payload: { code: 40_105, message: "Access token expired", data: {} },
      }),
      async () => {
        const exit = await runExit(listTikTokCampaigns(token, advertiserId));
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("denied");
        }
      }
    );

    await withTikTokApi(
      () => ({
        payload: {
          code: 0,
          data: {
            list: [
              {
                advertiser_id: "999999",
                name: "Foreign Account",
                currency: "USD",
                timezone: "UTC",
                status: "STATUS_ENABLE",
              },
            ],
          },
        },
      }),
      async () => {
        const exit = await runExit(
          getTikTokAdvertiserInfo(token, [advertiserId])
        );
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("invalid");
        }
      }
    );

    await withTikTokApi(
      () => ({
        payload: {
          code: 0,
          data: {
            list: [
              {
                advertiser_id: "999999",
                campaign_id: "111",
                campaign_name: "Foreign Campaign",
                operation_status: "ENABLE",
              },
            ],
            page_info: {
              page: 1,
              page_size: 100,
              total_number: 1,
              total_page: 1,
            },
          },
        },
      }),
      async () => {
        const exit = await runExit(listTikTokCampaigns(token, advertiserId));
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("invalid");
        }
      }
    );

    await withTikTokApi(
      () => ({
        payload: {
          code: 0,
          data: {
            list: [],
            page_info: {
              page: 1,
              page_size: 100,
              total_number: 5,
              total_page: 1,
            },
          },
        },
      }),
      async () => {
        const exit = await runExit(listTikTokCampaigns(token, advertiserId));
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("invalid");
        }
      }
    );
  });
});
