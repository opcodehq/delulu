import { Effect, Redacted, Schema } from "effect";
import { advertisingJson } from "./advertising-http";

const apiBase = "https://business-api.tiktok.com/open_api/v1.3";
const authPortal = "https://business-api.tiktok.com/portal/auth";
const entityPageSize = 100;
const maxAdvertiserBatch = 100;

export const TikTokAdvertiserId = Schema.String.check(
  Schema.isPattern(/^[1-9][0-9]{0,19}$/)
);
const tiktokAppId = Schema.String.check(Schema.isPattern(/^[1-9][0-9]{0,24}$/));
const currencyCode = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/));
const timeZoneName = Schema.NonEmptyString.check(Schema.isMaxLength(128));
const optionalText = Schema.optional(Schema.NullOr(Schema.String));
const optionalBudget = Schema.optional(Schema.NullOr(Schema.Number));

export interface TikTokAdsApp {
  readonly appId: string;
  readonly secret: Redacted.Redacted<string>;
  readonly redirectUri: string;
}

const envelope = Schema.Struct({
  code: Schema.Int,
  message: Schema.optional(Schema.String),
  data: Schema.Unknown,
});

const tokenData = Schema.Struct({
  access_token: Schema.NonEmptyString,
  advertiser_ids: Schema.Array(TikTokAdvertiserId).check(
    Schema.isMaxLength(1000)
  ),
  scope: Schema.optional(Schema.Array(Schema.Int)),
});

const authorizedAdvertisersData = Schema.Struct({
  list: Schema.Array(
    Schema.Struct({
      advertiser_id: TikTokAdvertiserId,
      advertiser_name: Schema.String.check(Schema.isMaxLength(512)),
    })
  ).check(Schema.isMaxLength(1000)),
});

const advertiserInfoData = Schema.Struct({
  list: Schema.Array(
    Schema.Struct({
      advertiser_id: TikTokAdvertiserId,
      name: Schema.String.check(Schema.isMaxLength(512)),
      currency: currencyCode,
      timezone: timeZoneName,
      status: Schema.NonEmptyString,
    })
  ).check(Schema.isMaxLength(maxAdvertiserBatch)),
});

const pageInfoSchema = Schema.Struct({
  page: Schema.Int,
  page_size: Schema.Int,
  total_number: Schema.Int,
  total_page: Schema.Int,
});

const campaignRow = Schema.Struct({
  advertiser_id: TikTokAdvertiserId,
  campaign_id: TikTokAdvertiserId,
  campaign_name: Schema.String.check(Schema.isMaxLength(512)),
  objective_type: optionalText,
  operation_status: Schema.NonEmptyString,
  secondary_status: optionalText,
  budget_mode: optionalText,
  budget: optionalBudget,
});

const campaignPageData = Schema.Struct({
  list: Schema.Array(campaignRow).check(Schema.isMaxLength(entityPageSize)),
  page_info: pageInfoSchema,
});

const adGroupRow = Schema.Struct({
  advertiser_id: TikTokAdvertiserId,
  campaign_id: TikTokAdvertiserId,
  adgroup_id: TikTokAdvertiserId,
  adgroup_name: Schema.String.check(Schema.isMaxLength(512)),
  operation_status: Schema.NonEmptyString,
  secondary_status: optionalText,
  budget_mode: optionalText,
  budget: optionalBudget,
  optimization_goal: optionalText,
  billing_event: optionalText,
});

const adGroupPageData = Schema.Struct({
  list: Schema.Array(adGroupRow).check(Schema.isMaxLength(entityPageSize)),
  page_info: pageInfoSchema,
});

const adRow = Schema.Struct({
  advertiser_id: TikTokAdvertiserId,
  campaign_id: TikTokAdvertiserId,
  adgroup_id: TikTokAdvertiserId,
  ad_id: TikTokAdvertiserId,
  ad_name: Schema.String.check(Schema.isMaxLength(512)),
  operation_status: Schema.NonEmptyString,
  secondary_status: optionalText,
  ad_format: optionalText,
});

const adPageData = Schema.Struct({
  list: Schema.Array(adRow).check(Schema.isMaxLength(entityPageSize)),
  page_info: pageInfoSchema,
});

function isValidHttpsUrl(value: string) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function validateApp(app: TikTokAdsApp) {
  return (
    Schema.is(tiktokAppId)(app.appId) &&
    Redacted.value(app.secret).trim().length > 0 &&
    isValidHttpsUrl(app.redirectUri)
  );
}

function mapTikTokCode(code: number): "denied" | "invalid" | "unavailable" {
  // TikTok Business API auth/permission error codes (401xx auth, 40001/40002 invalid/permission).
  if (code === 40_105 || code === 40_100 || code === 40_104) {
    return "denied";
  }
  return "unavailable";
}

function validatePageInfo(
  requestedPage: number,
  listLength: number,
  info: typeof pageInfoSchema.Type
) {
  if (
    info.page !== requestedPage ||
    info.page_size !== entityPageSize ||
    info.total_number < 0 ||
    info.total_page < 0
  ) {
    return false;
  }
  const expectedPages = Math.ceil(info.total_number / entityPageSize);
  if (
    info.total_page !== expectedPages &&
    !(info.total_number === 0 && info.total_page === 1)
  ) {
    return false;
  }
  const remaining = Math.max(
    0,
    info.total_number - (requestedPage - 1) * entityPageSize
  );
  return listLength === Math.min(entityPageSize, remaining);
}

export function tiktokAdsAuthorizationUrl(app: TikTokAdsApp, state: string) {
  if (!(validateApp(app) && state.trim())) {
    throw new Error("Invalid TikTok Ads authorization parameters");
  }
  const url = new URL(authPortal);
  url.searchParams.set("app_id", app.appId);
  url.searchParams.set("state", state);
  url.searchParams.set("redirect_uri", app.redirectUri);
  return url.toString();
}

export const exchangeTikTokAdsCode = Effect.fn("TikTokAds.exchangeCode")(
  function* (app: TikTokAdsApp, authCode: string) {
    if (!(validateApp(app) && authCode.trim())) {
      return yield* Effect.fail("invalid" as const);
    }
    const result = yield* advertisingJson(
      new URL(`${apiBase}/oauth2/access_token/`),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          app_id: app.appId,
          secret: Redacted.value(app.secret),
          auth_code: authCode,
        }),
      },
      envelope,
      256_000,
      "invalid"
    );
    if (result.code !== 0) {
      return yield* Effect.fail(mapTikTokCode(result.code));
    }
    const data = yield* Schema.decodeUnknownEffect(tokenData)(result.data).pipe(
      Effect.mapError(() => "invalid" as const)
    );
    const advertiserIds = [...new Set(data.advertiser_ids)];
    return {
      accessToken: Redacted.make(data.access_token),
      advertiserIds,
      scope: data.scope ?? [],
    };
  }
);

export const listTikTokAdvertisers = Effect.fn("TikTokAds.listAdvertisers")(
  function* (app: TikTokAdsApp, token: Redacted.Redacted<string>) {
    if (!(validateApp(app) && Redacted.value(token).trim())) {
      return yield* Effect.fail("invalid" as const);
    }
    const url = new URL(`${apiBase}/oauth2/advertiser/get/`);
    url.searchParams.set("app_id", app.appId);
    url.searchParams.set("secret", Redacted.value(app.secret));
    const result = yield* advertisingJson(
      url,
      {
        method: "GET",
        headers: {
          "Access-Token": Redacted.value(token),
        },
      },
      envelope,
      512_000,
      "invalid"
    );
    if (result.code !== 0) {
      return yield* Effect.fail(mapTikTokCode(result.code));
    }
    const data = yield* Schema.decodeUnknownEffect(authorizedAdvertisersData)(
      result.data
    ).pipe(Effect.mapError(() => "invalid" as const));
    const seen = new Set<string>();
    const advertisers: { id: string; name: string }[] = [];
    for (const item of data.list) {
      if (seen.has(item.advertiser_id)) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(item.advertiser_id);
      advertisers.push({
        id: item.advertiser_id,
        name: item.advertiser_name,
      });
    }
    return advertisers;
  }
);

export const getTikTokAdvertiserInfo = Effect.fn("TikTokAds.advertiserInfo")(
  function* (
    token: Redacted.Redacted<string>,
    advertiserIds: readonly string[]
  ) {
    const requested = [...new Set(advertiserIds)];
    if (
      !Redacted.value(token).trim() ||
      requested.length === 0 ||
      requested.length > maxAdvertiserBatch ||
      !requested.every((value) => Schema.is(TikTokAdvertiserId)(value))
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const url = new URL(`${apiBase}/advertiser/info/`);
    url.searchParams.set("advertiser_ids", JSON.stringify(requested));
    url.searchParams.set(
      "fields",
      JSON.stringify([
        "advertiser_id",
        "name",
        "currency",
        "timezone",
        "status",
      ])
    );
    const result = yield* advertisingJson(
      url,
      {
        method: "GET",
        headers: {
          "Access-Token": Redacted.value(token),
        },
      },
      envelope,
      512_000,
      "invalid"
    );
    if (result.code !== 0) {
      return yield* Effect.fail(mapTikTokCode(result.code));
    }
    const data = yield* Schema.decodeUnknownEffect(advertiserInfoData)(
      result.data
    ).pipe(Effect.mapError(() => "invalid" as const));
    const allowed = new Set(requested);
    const seen = new Set<string>();
    const accounts: {
      id: string;
      name: string;
      currency: string;
      timeZone: string;
      status: string;
    }[] = [];
    for (const item of data.list) {
      if (!allowed.has(item.advertiser_id) || seen.has(item.advertiser_id)) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(item.advertiser_id);
      accounts.push({
        id: item.advertiser_id,
        name: item.name,
        currency: item.currency,
        timeZone: item.timezone,
        status: item.status,
      });
    }
    return accounts;
  }
);

export const listTikTokCampaigns = Effect.fn("TikTokAds.listCampaigns")(
  function* (token: Redacted.Redacted<string>, advertiserId: string, page = 1) {
    if (
      !(
        Redacted.value(token).trim() &&
        Schema.is(TikTokAdvertiserId)(advertiserId) &&
        Number.isInteger(page)
      ) ||
      page < 1
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const url = new URL(`${apiBase}/campaign/get/`);
    url.searchParams.set("advertiser_id", advertiserId);
    url.searchParams.set("page", String(page));
    url.searchParams.set("page_size", String(entityPageSize));
    const result = yield* advertisingJson(
      url,
      {
        method: "GET",
        headers: { "Access-Token": Redacted.value(token) },
      },
      envelope,
      1_000_000,
      "invalid"
    );
    if (result.code !== 0) {
      return yield* Effect.fail(mapTikTokCode(result.code));
    }
    const data = yield* Schema.decodeUnknownEffect(campaignPageData)(
      result.data
    ).pipe(Effect.mapError(() => "invalid" as const));
    if (!validatePageInfo(page, data.list.length, data.page_info)) {
      return yield* Effect.fail("invalid" as const);
    }
    const seen = new Set<string>();
    const items = [];
    for (const row of data.list) {
      if (row.advertiser_id !== advertiserId || seen.has(row.campaign_id)) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(row.campaign_id);
      items.push({
        id: row.campaign_id,
        advertiserId: row.advertiser_id,
        name: row.campaign_name,
        objective: row.objective_type ?? null,
        status: row.operation_status,
        secondaryStatus: row.secondary_status ?? null,
        budgetMode: row.budget_mode ?? null,
        budget: row.budget ?? null,
      });
    }
    return {
      items,
      page: data.page_info.page,
      total: data.page_info.total_number,
      hasMore: data.page_info.page < data.page_info.total_page,
    };
  }
);

export const listTikTokAdGroups = Effect.fn("TikTokAds.listAdGroups")(
  function* (
    token: Redacted.Redacted<string>,
    advertiserId: string,
    options: { readonly campaignId?: string; readonly page?: number } = {}
  ) {
    const page = options.page ?? 1;
    if (
      !(
        Redacted.value(token).trim() &&
        Schema.is(TikTokAdvertiserId)(advertiserId)
      ) ||
      (options.campaignId !== undefined &&
        !Schema.is(TikTokAdvertiserId)(options.campaignId)) ||
      !Number.isInteger(page) ||
      page < 1
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const url = new URL(`${apiBase}/adgroup/get/`);
    url.searchParams.set("advertiser_id", advertiserId);
    url.searchParams.set("page", String(page));
    url.searchParams.set("page_size", String(entityPageSize));
    if (options.campaignId) {
      url.searchParams.set(
        "filtering",
        JSON.stringify({ campaign_ids: [options.campaignId] })
      );
    }
    const result = yield* advertisingJson(
      url,
      {
        method: "GET",
        headers: { "Access-Token": Redacted.value(token) },
      },
      envelope,
      1_000_000,
      "invalid"
    );
    if (result.code !== 0) {
      return yield* Effect.fail(mapTikTokCode(result.code));
    }
    const data = yield* Schema.decodeUnknownEffect(adGroupPageData)(
      result.data
    ).pipe(Effect.mapError(() => "invalid" as const));
    if (!validatePageInfo(page, data.list.length, data.page_info)) {
      return yield* Effect.fail("invalid" as const);
    }
    const seen = new Set<string>();
    const items = [];
    for (const row of data.list) {
      if (
        row.advertiser_id !== advertiserId ||
        (options.campaignId && row.campaign_id !== options.campaignId) ||
        seen.has(row.adgroup_id)
      ) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(row.adgroup_id);
      items.push({
        id: row.adgroup_id,
        campaignId: row.campaign_id,
        advertiserId: row.advertiser_id,
        name: row.adgroup_name,
        status: row.operation_status,
        secondaryStatus: row.secondary_status ?? null,
        budgetMode: row.budget_mode ?? null,
        budget: row.budget ?? null,
        optimizationGoal: row.optimization_goal ?? null,
        billingEvent: row.billing_event ?? null,
      });
    }
    return {
      items,
      page: data.page_info.page,
      total: data.page_info.total_number,
      hasMore: data.page_info.page < data.page_info.total_page,
    };
  }
);

export const listTikTokAds = Effect.fn("TikTokAds.listAds")(function* (
  token: Redacted.Redacted<string>,
  advertiserId: string,
  options: {
    readonly campaignId?: string;
    readonly adGroupId?: string;
    readonly page?: number;
  } = {}
) {
  const page = options.page ?? 1;
  if (
    !(
      Redacted.value(token).trim() &&
      Schema.is(TikTokAdvertiserId)(advertiserId)
    ) ||
    (options.campaignId !== undefined &&
      !Schema.is(TikTokAdvertiserId)(options.campaignId)) ||
    (options.adGroupId !== undefined &&
      !Schema.is(TikTokAdvertiserId)(options.adGroupId)) ||
    !Number.isInteger(page) ||
    page < 1
  ) {
    return yield* Effect.fail("invalid" as const);
  }
  const url = new URL(`${apiBase}/ad/get/`);
  url.searchParams.set("advertiser_id", advertiserId);
  url.searchParams.set("page", String(page));
  url.searchParams.set("page_size", String(entityPageSize));
  const filtering: Record<string, string[]> = {};
  if (options.campaignId) {
    filtering.campaign_ids = [options.campaignId];
  }
  if (options.adGroupId) {
    filtering.adgroup_ids = [options.adGroupId];
  }
  if (Object.keys(filtering).length > 0) {
    url.searchParams.set("filtering", JSON.stringify(filtering));
  }
  const result = yield* advertisingJson(
    url,
    {
      method: "GET",
      headers: { "Access-Token": Redacted.value(token) },
    },
    envelope,
    1_000_000,
    "invalid"
  );
  if (result.code !== 0) {
    return yield* Effect.fail(mapTikTokCode(result.code));
  }
  const data = yield* Schema.decodeUnknownEffect(adPageData)(result.data).pipe(
    Effect.mapError(() => "invalid" as const)
  );
  if (!validatePageInfo(page, data.list.length, data.page_info)) {
    return yield* Effect.fail("invalid" as const);
  }
  const seen = new Set<string>();
  const items = [];
  for (const row of data.list) {
    if (
      row.advertiser_id !== advertiserId ||
      (options.campaignId && row.campaign_id !== options.campaignId) ||
      (options.adGroupId && row.adgroup_id !== options.adGroupId) ||
      seen.has(row.ad_id)
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    seen.add(row.ad_id);
    items.push({
      id: row.ad_id,
      adGroupId: row.adgroup_id,
      campaignId: row.campaign_id,
      advertiserId: row.advertiser_id,
      name: row.ad_name,
      status: row.operation_status,
      secondaryStatus: row.secondary_status ?? null,
      adFormat: row.ad_format ?? null,
    });
  }
  return {
    items,
    page: data.page_info.page,
    total: data.page_info.total_number,
    hasMore: data.page_info.page < data.page_info.total_page,
  };
});
