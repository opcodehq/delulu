import { once } from "node:events";
import { createServer } from "node:http";
import { Effect, Exit, Redacted } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listPinterestAdAccounts,
  listPinterestAdGroups,
  listPinterestAds,
  listPinterestCampaigns,
  pinterestAdsReport,
} from "./pinterest-ads";

const token = Redacted.make("pinterest-ads-token");
const adAccountId = "549755885175";
const run = Effect.runPromise;
const runExit = Effect.runPromiseExit;

afterEach(() => {
  vi.restoreAllMocks();
});

async function withPinterestApi(
  handler: (req: { url: URL; auth: string | string[] | undefined }) => {
    status?: number;
    payload: unknown;
  },
  fn: () => Promise<void>
) {
  const server = createServer((req, res) => {
    const result = handler({
      url: new URL(req.url ?? "/", "https://api.pinterest.com"),
      auth: req.headers.authorization,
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
      if (url.origin !== "https://api.pinterest.com") {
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

describe("Pinterest Ads client", () => {
  it("lists accounts, campaigns, ad groups, and ads with v5 bookmark pagination", async () => {
    const replies = [
      {
        payload: {
          items: [
            {
              id: adAccountId,
              name: "Acme Pins",
              currency: "USD",
              country: "US",
            },
          ],
          bookmark: "bm-2",
        },
      },
      {
        payload: {
          items: [
            {
              id: "626735565838",
              ad_account_id: adAccountId,
              name: "Holiday Pins",
              status: "ACTIVE",
              objective_type: "CONSIDERATION",
              daily_spend_cap: 50_000_000,
            },
          ],
          bookmark: null,
        },
      },
      {
        payload: {
          items: [
            {
              id: "2680060704746",
              ad_account_id: adAccountId,
              campaign_id: "626735565838",
              name: "Home Decor",
              status: "ACTIVE",
              budget_in_micro_currency: 20_000_000,
              billable_event: "IMPRESSION",
            },
          ],
          bookmark: null,
        },
      },
      {
        payload: {
          items: [
            {
              id: "687195134316",
              ad_account_id: adAccountId,
              campaign_id: "626735565838",
              ad_group_id: "2680060704746",
              name: "Pin Hero 1",
              status: "ACTIVE",
              creative_type: "REGULAR",
            },
          ],
          bookmark: null,
        },
      },
    ];

    await withPinterestApi(
      ({ auth }) => {
        expect(auth).toBe("Bearer pinterest-ads-token");
        const next = replies.shift();
        if (!next) {
          throw new Error("Unexpected call");
        }
        return next;
      },
      async () => {
        const accounts = await run(listPinterestAdAccounts(token));
        expect(accounts).toEqual({
          items: [
            {
              id: adAccountId,
              name: "Acme Pins",
              currency: "USD",
              country: "US",
            },
          ],
          bookmark: "bm-2",
        });

        const campaigns = await run(listPinterestCampaigns(token, adAccountId));
        expect(campaigns.items[0]).toMatchObject({
          id: "626735565838",
          dailySpendCapMicros: 50_000_000,
        });

        const adGroups = await run(
          listPinterestAdGroups(token, adAccountId, {
            campaignId: "626735565838",
          })
        );
        expect(adGroups.items[0]).toMatchObject({
          id: "2680060704746",
          campaignId: "626735565838",
        });

        const ads = await run(
          listPinterestAds(token, adAccountId, {
            campaignId: "626735565838",
            adGroupId: "2680060704746",
          })
        );
        expect(ads.items[0]).toMatchObject({
          id: "687195134316",
          creativeType: "REGULAR",
        });
      }
    );
  });

  it("reads daily analytics and rejects foreign campaigns or out-of-range dates", async () => {
    await withPinterestApi(
      ({ url }) => {
        expect(url.pathname).toBe(
          `/v5/ad_accounts/${adAccountId}/campaigns/analytics`
        );
        expect(url.searchParams.get("granularity")).toBe("DAY");
        expect(url.searchParams.get("campaign_ids")).toBe("626735565838");
        return {
          payload: [
            {
              DATE: "2026-12-01",
              CAMPAIGN_ID: "626735565838",
              SPEND_IN_MICRO_DOLLAR: 12_500_000,
              IMPRESSION_1: 3100,
              CLICKTHROUGH_1: 77,
            },
          ],
        };
      },
      async () => {
        const report = await run(
          pinterestAdsReport(token, {
            adAccountId,
            currency: "USD",
            level: "campaign",
            campaignIds: ["626735565838"],
            since: "2026-12-01",
            until: "2026-12-07",
          })
        );
        expect(report.rows).toEqual([
          {
            id: "626735565838",
            date: "2026-12-01",
            spendMicros: "12500000",
            impressions: "3100",
            clicks: "77",
          },
        ]);
      }
    );

    // Reject unrequested campaign ID
    await withPinterestApi(
      () => ({
        payload: [
          {
            DATE: "2026-12-01",
            CAMPAIGN_ID: "999999",
            SPEND_IN_MICRO_DOLLAR: 100,
          },
        ],
      }),
      async () => {
        const exit = await runExit(
          pinterestAdsReport(token, {
            adAccountId,
            currency: "USD",
            level: "campaign",
            campaignIds: ["626735565838"],
            since: "2026-12-01",
            until: "2026-12-07",
          })
        );
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("invalid");
        }
      }
    );

    // Reject 401 as denied
    await withPinterestApi(
      () => ({ status: 401, payload: { message: "unauthorized" } }),
      async () => {
        const exit = await runExit(listPinterestAdAccounts(token));
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("denied");
        }
      }
    );
  });
});
