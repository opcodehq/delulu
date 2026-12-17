import { once } from "node:events";
import { createServer } from "node:http";
import { Effect, Exit, Redacted } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  linkedinAdsReport,
  listLinkedInAdAccounts,
  listLinkedInCampaigns,
  listLinkedInCreatives,
} from "./linkedin-ads";

const token = Redacted.make("linkedin-ads-token");
const accountId = "509876543";
const run = Effect.runPromise;
const runExit = Effect.runPromiseExit;

afterEach(() => {
  vi.restoreAllMocks();
});

async function withLinkedInApi(
  handler: (req: {
    method: string | undefined;
    url: URL;
    headers: Record<string, string | string[] | undefined>;
  }) => { status?: number; payload: unknown },
  fn: () => Promise<void>
) {
  const server = createServer((req, res) => {
    const result = handler({
      method: req.method,
      url: new URL(req.url ?? "/", "https://api.linkedin.com"),
      headers: req.headers,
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
      if (url.origin !== "https://api.linkedin.com") {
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

describe("LinkedIn Ads client", () => {
  it("lists accounts, campaigns, and creatives with versioned Restli headers", async () => {
    const seen: {
      pathname: string;
      search: string;
      version: string | string[] | undefined;
      protocol: string | string[] | undefined;
      auth: string | string[] | undefined;
    }[] = [];

    const replies = [
      {
        payload: {
          elements: [
            {
              id: 509_876_543,
              name: "Acme B2B",
              currency: "USD",
              status: "ACTIVE",
              type: "BUSINESS",
            },
          ],
          metadata: { nextPageToken: "tok-2" },
        },
      },
      {
        payload: {
          elements: [
            {
              id: 777_111,
              account: `urn:li:sponsoredAccount:${accountId}`,
              name: "Q4 Demand",
              status: "ACTIVE",
              type: "SPONSORED_UPDATES",
              costType: "CPM",
              dailyBudget: { amount: "100.00", currencyCode: "USD" },
            },
          ],
        },
      },
      {
        payload: {
          elements: [
            {
              id: "urn:li:sponsoredCreative:888222",
              account: `urn:li:sponsoredAccount:${accountId}`,
              campaign: "urn:li:sponsoredCampaign:777111",
              intendedStatus: "ACTIVE",
            },
          ],
        },
      },
    ];

    await withLinkedInApi(
      ({ url, headers }) => {
        seen.push({
          pathname: url.pathname,
          search: url.search,
          version: headers["linkedin-version"],
          protocol: headers["x-restli-protocol-version"],
          auth: headers.authorization,
        });
        const next = replies.shift();
        if (!next) {
          throw new Error("Unexpected call");
        }
        return next;
      },
      async () => {
        const accounts = await run(listLinkedInAdAccounts(token));
        expect(accounts).toEqual({
          items: [
            {
              id: accountId,
              name: "Acme B2B",
              currency: "USD",
              status: "ACTIVE",
              type: "BUSINESS",
            },
          ],
          nextPageToken: "tok-2",
        });

        const campaigns = await run(listLinkedInCampaigns(token, accountId));
        expect(campaigns.items[0]).toEqual({
          id: "777111",
          accountId,
          name: "Q4 Demand",
          status: "ACTIVE",
          type: "SPONSORED_UPDATES",
          costType: "CPM",
          dailyBudget: { amount: "100.00", currencyCode: "USD" },
          totalBudget: null,
        });

        const creatives = await run(listLinkedInCreatives(token, accountId));
        expect(creatives.items[0]).toEqual({
          id: "urn:li:sponsoredCreative:888222",
          accountId,
          campaignUrn: "urn:li:sponsoredCampaign:777111",
          status: "ACTIVE",
        });
      }
    );

    expect(seen).toHaveLength(3);
    for (const call of seen) {
      expect(call.version).toBe("202607");
      expect(call.protocol).toBe("2.0.0");
      expect(call.auth).toBe("Bearer linkedin-ads-token");
    }
    expect(seen[0]?.pathname).toBe("/rest/adAccounts");
    expect(seen[1]?.pathname).toBe(`/rest/adAccounts/${accountId}/adCampaigns`);
    expect(seen[2]?.pathname).toBe(`/rest/adAccounts/${accountId}/creatives`);
  });

  it("reads daily adAnalytics reports and enforces account, URN, and date boundaries", async () => {
    let capturedUrl = "";
    await withLinkedInApi(
      ({ url }) => {
        capturedUrl = url.pathname + url.search;
        return {
          payload: {
            elements: [
              {
                pivotValues: ["urn:li:sponsoredCampaign:777111"],
                dateRange: {
                  start: { year: 2026, month: 12, day: 1 },
                  end: { year: 2026, month: 12, day: 1 },
                },
                impressions: 2400,
                clicks: 58,
                costInLocalCurrency: "44.12",
                costInUsd: "44.12",
              },
            ],
          },
        };
      },
      async () => {
        const report = await run(
          linkedinAdsReport(token, {
            accountId,
            currency: "USD",
            level: "campaign",
            since: "2026-12-01",
            until: "2026-12-07",
          })
        );
        expect(report.rows).toEqual([
          {
            id: "777111",
            date: "2026-12-01",
            impressions: "2400",
            clicks: "58",
            spendLocal: "44.12",
            spendUsd: "44.12",
          },
        ]);
      }
    );
    expect(capturedUrl).toContain("/rest/adAnalytics?q=analytics");
    expect(capturedUrl).toContain("pivot=CAMPAIGN");
    expect(capturedUrl).toContain("timeGranularity=DAILY");
    expect(capturedUrl).toContain(
      "dateRange=(start:(year:2026,month:12,day:1),end:(year:2026,month:12,day:7))"
    );

    // Reject foreign account in campaign listing
    await withLinkedInApi(
      () => ({
        payload: {
          elements: [
            {
              id: 777_111,
              account: "urn:li:sponsoredAccount:999999",
              name: "Foreign",
              status: "ACTIVE",
            },
          ],
        },
      }),
      async () => {
        const exit = await runExit(listLinkedInCampaigns(token, accountId));
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("invalid");
        }
      }
    );

    // Reject out-of-range date and wrong account URN on report
    await withLinkedInApi(
      () => ({
        payload: {
          elements: [
            {
              pivotValues: ["urn:li:sponsoredAccount:999999"],
              dateRange: { start: { year: 2026, month: 12, day: 1 } },
              impressions: 10,
              clicks: 1,
              costInLocalCurrency: "1.00",
            },
          ],
        },
      }),
      async () => {
        const exit = await runExit(
          linkedinAdsReport(token, {
            accountId,
            currency: "USD",
            level: "account",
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

    // Map 403 to denied
    await withLinkedInApi(
      () => ({ status: 403, payload: { message: "forbidden" } }),
      async () => {
        const exit = await runExit(listLinkedInAdAccounts(token));
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("denied");
        }
      }
    );
  });
});
