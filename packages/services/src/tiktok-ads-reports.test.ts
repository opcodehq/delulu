import { once } from "node:events";
import { createServer } from "node:http";
import { Effect, Exit, Redacted } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tiktokAdsReport } from "./tiktok-ads-reports";

const token = Redacted.make("tiktok-ads-token");
const baseInput = {
  advertiserId: "7001234567890123456",
  currency: "USD",
  timeZone: "UTC",
  level: "campaign" as const,
  since: "2026-12-01",
  until: "2026-12-07",
};

const runExit = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromiseExit(effect);

afterEach(() => {
  vi.restoreAllMocks();
});

async function withTikTokServer(
  handler: (req: {
    method: string | undefined;
    url: URL;
    accessToken: string | string[] | undefined;
    body: Record<string, unknown>;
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
      body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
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

function makeRow(
  dimensionKey: string,
  entityId: string,
  date: string,
  overrides: Partial<{
    advertiser_id: string;
    currency: string;
    timezone: string;
    spend: string;
    clicks: string;
    impressions: string;
  }> = {}
) {
  return {
    dimensions: {
      [dimensionKey]: entityId,
      stat_time_day: date,
    },
    metrics: {
      advertiser_id: overrides.advertiser_id ?? baseInput.advertiserId,
      currency: overrides.currency ?? baseInput.currency,
      timezone: overrides.timezone ?? baseInput.timeZone,
      spend: overrides.spend ?? "12.50",
      clicks: overrides.clicks ?? "42",
      impressions: overrides.impressions ?? "1200",
    },
  };
}

describe("tiktokAdsReport", () => {
  it("fetches and validates paginated daily reports over POST", async () => {
    const requests: {
      method: string | undefined;
      pathname: string;
      accessToken: string | string[] | undefined;
      body: Record<string, unknown>;
    }[] = [];

    const page1 = Array.from({ length: 1000 }, (_, index) =>
      makeRow("campaign_id", String(10_000 + index), "2026-12-01", {
        spend: "1.25",
        clicks: String(index),
        impressions: String(index * 10),
      })
    );
    const page2 = [
      makeRow("campaign_id", "20000", "2026-12-02", {
        spend: "0",
        clicks: "0",
        impressions: "5",
      }),
    ];

    await withTikTokServer(
      ({ method, url, accessToken, body }) => {
        requests.push({ method, pathname: url.pathname, accessToken, body });
        const page = body.page === 1 ? page1 : page2;
        return {
          payload: {
            code: 0,
            data: {
              list: page,
              page_info: {
                page: body.page,
                page_size: 1000,
                total_number: 1001,
                total_page: 2,
              },
            },
          },
        };
      },
      async () => {
        const result = await Effect.runPromise(
          tiktokAdsReport(token, baseInput)
        );
        expect(result.advertiserId).toBe(baseInput.advertiserId);
        expect(result.currency).toBe("USD");
        expect(result.timeZone).toBe("UTC");
        expect(result.level).toBe("campaign");
        expect(result.rows).toHaveLength(1001);
        expect(result.rows[0]).toEqual({
          id: "10000",
          date: "2026-12-01",
          spend: "1.25",
          clicks: "0",
          impressions: "0",
        });
        expect(result.rows[1000]).toEqual({
          id: "20000",
          date: "2026-12-02",
          spend: "0",
          clicks: "0",
          impressions: "5",
        });
      }
    );

    expect(requests).toHaveLength(2);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.pathname).toBe("/open_api/v2.0/report/integrated/get/");
    expect(requests[0]?.accessToken).toBe("tiktok-ads-token");
    expect(requests[0]?.body).toEqual({
      advertiser_ids: [baseInput.advertiserId],
      dimensions: ["campaign_id", "stat_time_day"],
      metrics: [
        "advertiser_id",
        "currency",
        "timezone",
        "spend",
        "clicks",
        "impressions",
      ],
      start_date: "2026-12-01",
      end_date: "2026-12-07",
      page: 1,
      page_size: 1000,
    });
    expect(requests[1]?.body.page).toBe(2);
  });

  it("handles an empty report without extra requests", async () => {
    let calls = 0;
    await withTikTokServer(
      () => {
        calls++;
        return {
          payload: {
            code: 0,
            data: {
              list: [],
              page_info: {
                page: 1,
                page_size: 1000,
                total_number: 0,
                total_page: 1,
              },
            },
          },
        };
      },
      async () => {
        const result = await Effect.runPromise(
          tiktokAdsReport(token, { ...baseInput, level: "account" })
        );
        expect(result.rows).toEqual([]);
      }
    );
    expect(calls).toBe(1);
  });

  it("rejects invalid inputs before making HTTP calls", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const cases = [
      { ...baseInput, since: "2026-12-08", until: "2026-12-07" },
      { ...baseInput, since: "2026-11-01", until: "2026-12-02" },
      { ...baseInput, advertiserId: "0123" },
      { ...baseInput, currency: "usd" },
    ];
    for (const invalid of cases) {
      const exit = await runExit(tiktokAdsReport(token, invalid));
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(String(exit.cause)).toContain("invalid");
      }
    }
    const blankTokenExit = await runExit(
      tiktokAdsReport(Redacted.make("   "), baseInput)
    );
    expect(Exit.isFailure(blankTokenExit)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("maps auth, provider, and incomplete/capped responses cleanly", async () => {
    await withTikTokServer(
      () => ({ status: 401, payload: { message: "revoked" } }),
      async () => {
        const exit = await runExit(tiktokAdsReport(token, baseInput));
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("denied");
        }
      }
    );

    await withTikTokServer(
      () => ({ payload: { code: 40_002, message: "rate limited", data: {} } }),
      async () => {
        const exit = await runExit(tiktokAdsReport(token, baseInput));
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("unavailable");
        }
      }
    );

    await withTikTokServer(
      () => ({
        payload: {
          code: 0,
          data: {
            list: [makeRow("campaign_id", "100", "2026-12-01")],
            page_info: {
              page: 1,
              page_size: 1000,
              total_number: 1,
              total_page: 1,
            },
            extra_info: { is_truncated: true },
          },
        },
      }),
      async () => {
        const exit = await runExit(tiktokAdsReport(token, baseInput));
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("incomplete");
        }
      }
    );

    await withTikTokServer(
      () => ({
        payload: {
          code: 0,
          data: {
            list: [],
            page_info: {
              page: 1,
              page_size: 1000,
              total_number: 20_000,
              total_page: 20,
            },
          },
        },
      }),
      async () => {
        const exit = await runExit(tiktokAdsReport(token, baseInput));
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("incomplete");
        }
      }
    );
  });

  it("rejects account boundary, currency, timezone, date, and duplicate row violations", async () => {
    const badPayloads = [
      // Wrong advertiser_id in metrics
      [
        makeRow("campaign_id", "100", "2026-12-01", {
          advertiser_id: "9999999",
        }),
      ],
      // Wrong currency
      [makeRow("campaign_id", "100", "2026-12-01", { currency: "EUR" })],
      // Wrong timezone
      [
        makeRow("campaign_id", "100", "2026-12-01", {
          timezone: "America/New_York",
        }),
      ],
      // Date outside requested window
      [makeRow("campaign_id", "100", "2026-12-08")],
      // Duplicate entity + date
      [
        makeRow("campaign_id", "100", "2026-12-01"),
        makeRow("campaign_id", "100", "2026-12-01"),
      ],
    ];

    for (const list of badPayloads) {
      await withTikTokServer(
        () => ({
          payload: {
            code: 0,
            data: {
              list,
              page_info: {
                page: 1,
                page_size: 1000,
                total_number: list.length,
                total_page: 1,
              },
            },
          },
        }),
        async () => {
          const exit = await runExit(tiktokAdsReport(token, baseInput));
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) {
            expect(String(exit.cause)).toContain("invalid");
          }
        }
      );
    }

    // Account-level row whose dimension does not match advertiserId
    await withTikTokServer(
      () => ({
        payload: {
          code: 0,
          data: {
            list: [makeRow("advertiser_id", "9999999", "2026-12-01")],
            page_info: {
              page: 1,
              page_size: 1000,
              total_number: 1,
              total_page: 1,
            },
          },
        },
      }),
      async () => {
        const exit = await runExit(
          tiktokAdsReport(token, { ...baseInput, level: "account" })
        );
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain("invalid");
        }
      }
    );
  });
});
