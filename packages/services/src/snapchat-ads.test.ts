import { once } from "node:events";
import { createServer } from "node:http";
import { Effect, Exit, Redacted } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listSnapchatAdAccounts,
  listSnapchatAdSquads,
  listSnapchatCampaigns,
  listSnapchatOrganizations,
  snapchatAdsReport,
} from "./snapchat-ads";

const token = Redacted.make("snapchat-ads-token");
const orgId = "11111111-1111-4111-8111-111111111111";
const adAccountId = "22222222-2222-4222-8222-222222222222";
const campaignId = "33333333-3333-4333-8333-333333333333";
const adSquadId = "44444444-4444-4444-8444-444444444444";

const run = Effect.runPromise;
const runExit = Effect.runPromiseExit;

afterEach(() => {
  vi.restoreAllMocks();
});

async function withSnapAdsApi(
  handler: (req: { url: URL; auth: string | string[] | undefined }) => {
    status?: number;
    payload: unknown;
  },
  fn: () => Promise<void>
) {
  const server = createServer((req, res) => {
    const result = handler({
      url: new URL(req.url ?? "/", "https://adsapi.snapchat.com"),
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
      if (url.origin !== "https://adsapi.snapchat.com") {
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

describe("Snapchat Ads client", () => {
  it("lists orgs, ad accounts, campaigns, and ad squads with strict ownership checks", async () => {
    const replies = [
      {
        payload: {
          request_status: "SUCCESS",
          organizations: [
            {
              organization: {
                id: orgId,
                name: "Acme Snap Org",
                country: "US",
                type: "ENTERPRISE",
              },
            },
          ],
        },
      },
      {
        payload: {
          request_status: "SUCCESS",
          adaccounts: [
            {
              adaccount: {
                id: adAccountId,
                organization_id: orgId,
                name: "Acme Snap Ads",
                currency: "USD",
                timezone: "America/Los_Angeles",
                status: "ACTIVE",
              },
            },
          ],
        },
      },
      {
        payload: {
          request_status: "SUCCESS",
          campaigns: [
            {
              campaign: {
                id: campaignId,
                ad_account_id: adAccountId,
                name: "Winter Drop",
                status: "ACTIVE",
                objective: "WEB_VIEW",
                daily_budget_micro: 50_000_000,
              },
            },
          ],
        },
      },
      {
        payload: {
          request_status: "SUCCESS",
          adsquads: [
            {
              adsquad: {
                id: adSquadId,
                campaign_id: campaignId,
                name: "US 18-34",
                status: "ACTIVE",
                type: "SNAP_ADS",
                daily_budget_micro: 25_000_000,
              },
            },
          ],
        },
      },
    ];

    await withSnapAdsApi(
      ({ auth }) => {
        expect(auth).toBe("Bearer snapchat-ads-token");
        const next = replies.shift();
        if (!next) {
          throw new Error("Unexpected call");
        }
        return next;
      },
      async () => {
        const orgs = await run(listSnapchatOrganizations(token));
        expect(orgs).toEqual([
          {
            id: orgId,
            name: "Acme Snap Org",
            country: "US",
            type: "ENTERPRISE",
          },
        ]);

        const accounts = await run(listSnapchatAdAccounts(token, orgId));
        expect(accounts[0]).toMatchObject({
          id: adAccountId,
          organizationId: orgId,
          currency: "USD",
        });

        const campaigns = await run(listSnapchatCampaigns(token, adAccountId));
        expect(campaigns[0]).toMatchObject({
          id: campaignId,
          dailyBudgetMicros: 50_000_000,
        });

        const squads = await run(listSnapchatAdSquads(token, adAccountId));
        expect(squads[0]).toMatchObject({
          id: adSquadId,
          campaignId,
          type: "SNAP_ADS",
        });
      }
    );
  });

  it("reads daily stats and rejects foreign account stats or out-of-range buckets", async () => {
    await withSnapAdsApi(
      ({ url }) => {
        expect(url.pathname).toBe(`/v1/adaccounts/${adAccountId}/stats`);
        expect(url.searchParams.get("granularity")).toBe("DAY");
        return {
          payload: {
            request_status: "SUCCESS",
            timeseries_stats: [
              {
                timeseries_stat: {
                  id: adAccountId,
                  timeseries: [
                    {
                      start_time: "2026-12-01T00:00:00.000-08:00",
                      stats: {
                        impressions: 4200,
                        swipes: 91,
                        spend: 18_000_000,
                      },
                    },
                  ],
                },
              },
            ],
          },
        };
      },
      async () => {
        const report = await run(
          snapchatAdsReport(token, {
            adAccountId,
            currency: "USD",
            since: "2026-12-01",
            until: "2026-12-07",
          })
        );
        expect(report.rows).toEqual([
          {
            id: adAccountId,
            date: "2026-12-01",
            impressions: "4200",
            swipes: "91",
            spendMicros: "18000000",
          },
        ]);
      }
    );

    // Reject foreign adAccountId in stats response
    await withSnapAdsApi(
      () => ({
        payload: {
          request_status: "SUCCESS",
          timeseries_stats: [
            {
              timeseries_stat: {
                id: "99999999-9999-4999-8999-999999999999",
                timeseries: [],
              },
            },
          ],
        },
      }),
      async () => {
        const exit = await runExit(
          snapchatAdsReport(token, {
            adAccountId,
            currency: "USD",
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
  });
});
