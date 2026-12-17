import { AdvertisingDay } from "@delulu/core/domain/advertising";
import { Effect, Redacted, Schema } from "effect";
import { advertisingJson } from "./advertising-http";

const apiBase = "https://adsapi.snapchat.com/v1";

export const SnapchatAdUuid = Schema.String.check(
  Schema.isPattern(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  )
);
const currencyCode = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/));
const optionalText = Schema.optional(Schema.NullOr(Schema.String));
const optionalMicros = Schema.optional(
  Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
);

const organizationsResponse = Schema.Struct({
  request_status: Schema.Literal("SUCCESS"),
  organizations: Schema.Array(
    Schema.Struct({
      organization: Schema.Struct({
        id: SnapchatAdUuid,
        name: Schema.String.check(Schema.isMaxLength(512)),
        country: optionalText,
        type: optionalText,
      }),
    })
  ).check(Schema.isMaxLength(500)),
});

const adAccountsResponse = Schema.Struct({
  request_status: Schema.Literal("SUCCESS"),
  adaccounts: Schema.Array(
    Schema.Struct({
      adaccount: Schema.Struct({
        id: SnapchatAdUuid,
        organization_id: SnapchatAdUuid,
        name: Schema.String.check(Schema.isMaxLength(512)),
        currency: currencyCode,
        timezone: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
        status: Schema.NonEmptyString,
      }),
    })
  ).check(Schema.isMaxLength(500)),
});

const campaignsResponse = Schema.Struct({
  request_status: Schema.Literal("SUCCESS"),
  campaigns: Schema.Array(
    Schema.Struct({
      campaign: Schema.Struct({
        id: SnapchatAdUuid,
        ad_account_id: SnapchatAdUuid,
        name: Schema.String.check(Schema.isMaxLength(512)),
        status: Schema.NonEmptyString,
        objective: optionalText,
        daily_budget_micro: optionalMicros,
      }),
    })
  ).check(Schema.isMaxLength(1000)),
});

const adSquadsResponse = Schema.Struct({
  request_status: Schema.Literal("SUCCESS"),
  adsquads: Schema.Array(
    Schema.Struct({
      adsquad: Schema.Struct({
        id: SnapchatAdUuid,
        campaign_id: SnapchatAdUuid,
        name: Schema.String.check(Schema.isMaxLength(512)),
        status: Schema.NonEmptyString,
        type: optionalText,
        daily_budget_micro: optionalMicros,
      }),
    })
  ).check(Schema.isMaxLength(1000)),
});

const statsResponse = Schema.Struct({
  request_status: Schema.Literal("SUCCESS"),
  timeseries_stats: Schema.Array(
    Schema.Struct({
      timeseries_stat: Schema.Struct({
        id: SnapchatAdUuid,
        timeseries: Schema.Array(
          Schema.Struct({
            start_time: Schema.NonEmptyString,
            stats: Schema.Struct({
              impressions: Schema.optional(
                Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
              ),
              swipes: Schema.optional(
                Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
              ),
              spend: Schema.optional(
                Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
              ),
            }),
          })
        ).check(Schema.isMaxLength(400)),
      }),
    })
  ).check(Schema.isMinLength(1), Schema.isMaxLength(1)),
});

const reportInputSchema = Schema.Struct({
  adAccountId: SnapchatAdUuid,
  currency: currencyCode,
  since: AdvertisingDay,
  until: AdvertisingDay,
});

function headers(token: Redacted.Redacted<string>) {
  return {
    Authorization: `Bearer ${Redacted.value(token)}`,
  };
}

export const listSnapchatOrganizations = Effect.fn(
  "SnapchatAds.listOrganizations"
)(function* (token: Redacted.Redacted<string>) {
  if (!Redacted.value(token).trim()) {
    return yield* Effect.fail("invalid" as const);
  }
  const result = yield* advertisingJson(
    new URL(`${apiBase}/me/organizations`),
    { method: "GET", headers: headers(token) },
    organizationsResponse,
    1_000_000,
    "invalid"
  );
  const seen = new Set<string>();
  const items = [];
  for (const { organization: org } of result.organizations) {
    if (seen.has(org.id)) {
      return yield* Effect.fail("invalid" as const);
    }
    seen.add(org.id);
    items.push({
      id: org.id,
      name: org.name,
      country: org.country ?? null,
      type: org.type ?? null,
    });
  }
  return items;
});

export const listSnapchatAdAccounts = Effect.fn("SnapchatAds.listAdAccounts")(
  function* (token: Redacted.Redacted<string>, organizationId: string) {
    if (
      !(
        Redacted.value(token).trim() &&
        Schema.is(SnapchatAdUuid)(organizationId)
      )
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const result = yield* advertisingJson(
      new URL(`${apiBase}/organizations/${organizationId}/adaccounts`),
      { method: "GET", headers: headers(token) },
      adAccountsResponse,
      1_000_000,
      "invalid"
    );
    const seen = new Set<string>();
    const items = [];
    for (const { adaccount: acct } of result.adaccounts) {
      if (acct.organization_id !== organizationId || seen.has(acct.id)) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(acct.id);
      items.push({
        id: acct.id,
        organizationId: acct.organization_id,
        name: acct.name,
        currency: acct.currency,
        timeZone: acct.timezone,
        status: acct.status,
      });
    }
    return items;
  }
);

export const listSnapchatCampaigns = Effect.fn("SnapchatAds.listCampaigns")(
  function* (token: Redacted.Redacted<string>, adAccountId: string) {
    if (
      !(Redacted.value(token).trim() && Schema.is(SnapchatAdUuid)(adAccountId))
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const result = yield* advertisingJson(
      new URL(`${apiBase}/adaccounts/${adAccountId}/campaigns`),
      { method: "GET", headers: headers(token) },
      campaignsResponse,
      2_000_000,
      "invalid"
    );
    const seen = new Set<string>();
    const items = [];
    for (const { campaign } of result.campaigns) {
      if (campaign.ad_account_id !== adAccountId || seen.has(campaign.id)) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(campaign.id);
      items.push({
        id: campaign.id,
        adAccountId: campaign.ad_account_id,
        name: campaign.name,
        status: campaign.status,
        objective: campaign.objective ?? null,
        dailyBudgetMicros: campaign.daily_budget_micro ?? null,
      });
    }
    return items;
  }
);

export const listSnapchatAdSquads = Effect.fn("SnapchatAds.listAdSquads")(
  function* (token: Redacted.Redacted<string>, adAccountId: string) {
    if (
      !(Redacted.value(token).trim() && Schema.is(SnapchatAdUuid)(adAccountId))
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const result = yield* advertisingJson(
      new URL(`${apiBase}/adaccounts/${adAccountId}/adsquads`),
      { method: "GET", headers: headers(token) },
      adSquadsResponse,
      2_000_000,
      "invalid"
    );
    const seen = new Set<string>();
    const items = [];
    for (const { adsquad } of result.adsquads) {
      if (seen.has(adsquad.id)) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(adsquad.id);
      items.push({
        id: adsquad.id,
        adAccountId,
        campaignId: adsquad.campaign_id,
        name: adsquad.name,
        status: adsquad.status,
        type: adsquad.type ?? null,
        dailyBudgetMicros: adsquad.daily_budget_micro ?? null,
      });
    }
    return items;
  }
);

export const snapchatAdsReport = Effect.fn("SnapchatAds.report")(function* (
  token: Redacted.Redacted<string>,
  input: typeof reportInputSchema.Type
) {
  if (
    !Schema.is(reportInputSchema)(input) ||
    input.since > input.until ||
    Date.parse(input.until) - Date.parse(input.since) > 90 * 86_400_000 ||
    !Redacted.value(token).trim()
  ) {
    return yield* Effect.fail("invalid" as const);
  }
  const { adAccountId, currency, since, until } = input;
  const endExclusive = new Date(
    Date.parse(`${until}T00:00:00Z`) + 86_400_000
  ).toISOString();
  const url = new URL(`${apiBase}/adaccounts/${adAccountId}/stats`);
  url.searchParams.set("granularity", "DAY");
  url.searchParams.set("fields", "impressions,swipes,spend");
  url.searchParams.set("start_time", `${since}T00:00:00Z`);
  url.searchParams.set("end_time", endExclusive);

  const result = yield* advertisingJson(
    url,
    { method: "GET", headers: headers(token) },
    statsResponse,
    2_000_000,
    "invalid"
  );
  const stat = result.timeseries_stats[0]?.timeseries_stat;
  if (!stat || stat.id !== adAccountId) {
    return yield* Effect.fail("invalid" as const);
  }
  const seen = new Set<string>();
  const rows = [];
  for (const bucket of stat.timeseries) {
    const day = bucket.start_time.slice(0, 10);
    if (
      !Schema.is(AdvertisingDay)(day) ||
      day < since ||
      day > until ||
      seen.has(day)
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    seen.add(day);
    rows.push({
      id: adAccountId,
      date: day,
      impressions: String(bucket.stats.impressions ?? 0),
      swipes: String(bucket.stats.swipes ?? 0),
      spendMicros: String(bucket.stats.spend ?? 0),
    });
  }
  return { adAccountId, currency, since, until, rows };
});
