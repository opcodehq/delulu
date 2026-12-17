import { once } from "node:events";
import { createServer } from "node:http";
import { Effect, Exit, Redacted } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listXAdAccounts,
  listXCampaigns,
  listXLineItems,
  xAdsReport,
} from "./x-ads";

const token = Redacted.make("x-ads-token");
const accountId = "18ce54d4x5t";
const run = Effect.runPromise;
const runExit = Effect.runPromiseExit;

afterEach(() => {
  vi.restoreAllMocks();
});

async function withXAdsApi(
  handler: (req: { url: URL; auth: string | string[] | undefined }) => {
    status?: number;
    payload: unknown;
  },
  fn: () => Promise<void>
) {
  const server = createServer((req, res) => {
    const result = handler({
      url: new URL(req.url ?? "/", "https://ads-api.x.com"),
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
      if (url.origin !== "https://ads-api.x.com") {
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

describe("X Ads client", () => {
  it("lists accounts, campaigns, and line items with cursor pagination", async () => {
    const replies = [
      {
        payload: {
          data: [
            {
              id: accountId,
              name: "Acme X",
              currency: "USD",
              timezone: "America/Los_Angeles",
              approval_status: "ACCEPTED",
              deleted: false,
            },
          ],
          next_cursor: "cur-2",
        },
      },
      {
        payload: {
          data: [
            {
              id: "camp1",
              name: "Product Launch",
              currency: "USD",
              entity_status: "ACTIVE",
              daily_budget_amount_local_micro: 100_000_000,
            },
          ],
          next_cursor: null,
        },
      },
      {
        payload: {
          data: [
            {
              id: "li1",
              campaign_id: "camp1",
              name: "Tech Founders",
              entity_status: "ACTIVE",
              objective: "WEBSITE_CLICKS",
              bid_amount_local_micro: 2_500_000,
            },
          ],
          next_cursor: null,
        },
      },
    ];

    await withXAdsApi(
      ({ auth }) => {
        expect(auth).toBe("Bearer x-ads-token");
        const next = replies.shift();
        if (!next) {
          throw new Error("Unexpected call");
        }
        return next;
      },
      async () => {
        const accounts = await run(listXAdAccounts(token));
        expect(accounts).toEqual({
          items: [
            {
              id: accountId,
              name: "Acme X",
              currency: "USD",
              timeZone: "America/Los_Angeles",
              approvalStatus: "ACCEPTED",
              deleted: false,
            },
          ],
          nextCursor: "cur-2",
        });

        const campaigns = await run(listXCampaigns(token, accountId));
        expect(campaigns.items[0]).toMatchObject({
          id: "camp1",
          dailyBudgetMicros: 100_000_000,
        });

        const lineItems = await run(
          listXLineItems(token, accountId, { campaignId: "camp1" })
        );
        expect(lineItems.items[0]).toMatchObject({
          id: "li1",
          campaignId: "camp1",
          bidAmountMicros: 2_500_000,
        });
      }
    );
  });

  it("reads daily stats and rejects mismatched series lengths or foreign entities", async () => {
    await withXAdsApi(
      ({ url }) => {
        expect(url.pathname).toBe(`/12/stats/accounts/${accountId}`);
        expect(url.searchParams.get("entity")).toBe("CAMPAIGN");
        expect(url.searchParams.get("start_time")).toBe("2026-12-01T00:00:00Z");
        expect(url.searchParams.get("end_time")).toBe(
          "2026-12-03T00:00:00.000Z"
        );
        return {
          payload: {
            data: [
              {
                id: "camp1",
                id_data: [
                  {
                    metrics: {
                      impressions: [1000, 1500],
                      clicks: [20, 35],
                      billed_charge_local_micro: [5_000_000, 7_500_000],
                    },
                  },
                ],
              },
            ],
          },
        };
      },
      async () => {
        const report = await run(
          xAdsReport(token, {
            accountId,
            currency: "USD",
            entity: "CAMPAIGN",
            entityIds: ["camp1"],
            since: "2026-12-01",
            until: "2026-12-02",
          })
        );
        expect(report.rows).toEqual([
          {
            id: "camp1",
            date: "2026-12-01",
            impressions: "1000",
            clicks: "20",
            spendMicros: "5000000",
          },
          {
            id: "camp1",
            date: "2026-12-02",
            impressions: "1500",
            clicks: "35",
            spendMicros: "7500000",
          },
        ]);
      }
    );

    // Reject wrong series length
    await withXAdsApi(
      () => ({
        payload: {
          data: [
            {
              id: "camp1",
              id_data: [{ metrics: { impressions: [1000] } }],
            },
          ],
        },
      }),
      async () => {
        const exit = await runExit(
          xAdsReport(token, {
            accountId,
            currency: "USD",
            entity: "CAMPAIGN",
            entityIds: ["camp1"],
            since: "2026-12-01",
            until: "2026-12-02",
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
