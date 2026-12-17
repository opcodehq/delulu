import {
  MetaAccountId,
  MetaActionType,
  type MetaCampaignDraft,
  MetaDecimal,
  type MetaMode,
  MetaPixelId,
  type MetaReportRequest,
  MetaSpend,
  metaAdsScope,
} from "@delulu/contracts/meta-advertising";
import {
  AdvertisingCount,
  AdvertisingDay,
} from "@delulu/core/domain/advertising";
import { Effect, Redacted, Schema } from "effect";
import { advertisingJson } from "./advertising-http";
import { bytesToHex, hmacSha256 } from "./crypto";

const version = "v25.0";
const graph = "https://graph.facebook.com/" + version;
const digits = Schema.String.check(Schema.isPattern(/^[1-9][0-9]{0,24}$/));
const opaque = Schema.String.check(Schema.isPattern(/^[!-~]{1,4096}$/));
const accountFields =
  "id,account_id,name,account_status,currency,timezone_name";
const account = Schema.Struct({
  id: MetaAccountId,
  account_id: digits,
  user_tasks: Schema.optional(Schema.Array(Schema.String)),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  account_status: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 })
  ),
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
  timezone_name: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(128)
  ),
});
const paging = Schema.optional(
  Schema.Struct({
    next: Schema.optional(Schema.NonEmptyString),
    cursors: Schema.optional(Schema.Struct({ after: Schema.optional(opaque) })),
  })
);
const pixel = Schema.Struct({
  id: MetaPixelId,
  name: Schema.optional(Schema.String),
  is_unavailable: Schema.Boolean,
});
const pixelPage = Schema.Struct({
  data: Schema.Array(pixel).check(Schema.isMaxLength(25)),
  paging,
});
const page = Schema.Struct({
  data: Schema.Array(account).check(Schema.isMaxLength(25)),
  paging,
});
export function campaignFields(draft: typeof MetaCampaignDraft.Type) {
  return {
    name: draft.name,
    objective: draft.objective,
    lifetime_budget: draft.lifetimeBudgetMinor,
    buying_type: "AUCTION",
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    status: "PAUSED",
    special_ad_categories: JSON.stringify(draft.categories),
    ...(draft.categoryCountries.length
      ? {
          special_ad_category_country: JSON.stringify(draft.categoryCountries),
        }
      : {}),
  } as const;
}
const campaignReadback = Schema.Struct({
  id: digits,
  account_id: digits,
  name: Schema.String,
  objective: Schema.String,
  lifetime_budget: Schema.String,
  buying_type: Schema.String,
  bid_strategy: Schema.String,
  status: Schema.String,
  effective_status: Schema.String,
  special_ad_categories: Schema.Array(Schema.String),
  special_ad_category_country: Schema.optional(Schema.Array(Schema.String)),
});
const optionalText = Schema.optional(Schema.NullOr(Schema.String));
const deliverySettings = {
  id: digits,
  name: optionalText,
  status: Schema.NonEmptyString,
  effective_status: Schema.NonEmptyString,
  daily_budget: Schema.optional(Schema.NullOr(AdvertisingCount)),
  lifetime_budget: Schema.optional(Schema.NullOr(AdvertisingCount)),
};
const campaignPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      account_id: digits,
      ...deliverySettings,
      objective: optionalText,
      buying_type: optionalText,
      bid_strategy: optionalText,
    })
  ).check(Schema.isMaxLength(25)),
  paging,
});
const adSetPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      account_id: digits,
      campaign_id: digits,
      ...deliverySettings,
      optimization_goal: optionalText,
      billing_event: optionalText,
      targeting: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            geo_locations: Schema.optional(
              Schema.Struct({
                countries: Schema.optional(
                  Schema.Array(
                    Schema.String.check(Schema.isPattern(/^[A-Z]{2}$/))
                  )
                ),
              })
            ),
            publisher_platforms: Schema.optional(
              Schema.Array(Schema.NonEmptyString)
            ),
          })
        )
      ),
    })
  ).check(Schema.isMaxLength(25)),
  paging,
});
const creativeFields = "account_id,id,name,status,object_type";
const creative = Schema.Struct({
  account_id: digits,
  id: digits,
  name: optionalText,
  status: optionalText,
  object_type: optionalText,
});
export type MetaCreative = typeof creative.Type;
const creativePage = Schema.Struct({
  data: Schema.Array(creative).check(Schema.isMaxLength(25)),
  paging,
});
const adPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      account_id: digits,
      campaign_id: digits,
      adset_id: digits,
      id: digits,
      name: optionalText,
      status: Schema.NonEmptyString,
      effective_status: Schema.NonEmptyString,
      creative: Schema.optional(Schema.NullOr(creative)),
    })
  ).check(Schema.isMaxLength(25)),
  paging,
});
const actionStats = Schema.Array(
  Schema.Struct({
    action_type: MetaActionType,
    value: MetaDecimal,
  })
).check(
  Schema.makeFilter(
    (items) =>
      new Set(items.map((item) => item.action_type)).size === items.length
  )
);
const insights = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      account_id: digits,
      account_currency: account.fields.currency,
      date_start: AdvertisingDay,
      date_stop: AdvertisingDay,
      campaign_id: Schema.optional(digits),
      campaign_name: Schema.optional(Schema.String),
      adset_id: Schema.optional(digits),
      adset_name: Schema.optional(Schema.String),
      ad_id: Schema.optional(digits),
      ad_name: Schema.optional(Schema.String),
      spend: Schema.optional(Schema.NullOr(MetaSpend)),
      impressions: Schema.optional(Schema.NullOr(AdvertisingCount)),
      clicks: Schema.optional(Schema.NullOr(AdvertisingCount)),
      attribution_setting: Schema.optional(Schema.NullOr(Schema.String)),
      actions: Schema.optional(Schema.NullOr(actionStats)),
      action_values: Schema.optional(Schema.NullOr(actionStats)),
    })
  ).check(Schema.isMaxLength(25)),
  paging,
});
const hierarchyFields = {
  account: [],
  campaign: ["campaign_id", "campaign_name"],
  adset: ["campaign_id", "adset_id", "adset_name"],
  ad: ["campaign_id", "adset_id", "ad_id", "ad_name"],
};
const tokenInfo = Schema.Struct({
  data: Schema.Struct({
    app_id: digits,
    user_id: digits,
    type: Schema.Literal("USER"),
    is_valid: Schema.Literal(true),
    scopes: Schema.Array(Schema.String),
    expires_at: Schema.Int,
    data_access_expires_at: Schema.Int,
  }),
});
const issued = Schema.Struct({ access_token: opaque });
export interface MetaApp {
  readonly appId: string;
  readonly secret: Redacted.Redacted<string>;
  readonly redirectUri: string;
}
export class MetaAdsError extends Schema.TaggedError<MetaAdsError>()(
  "MetaAdsError",
  {
    reason: Schema.Literals([
      "unavailable",
      "denied",
      "invalid",
      "expired",
      "conflict",
      "uncertain",
    ]),
  }
) {}
export const metaError = (reason: MetaAdsError["reason"]) =>
  new MetaAdsError({ reason });

function request<S extends Schema.Decoder<unknown, never>>(
  url: URL,
  init: RequestInit,
  schema: S
) {
  return advertisingJson(url, init, schema, 512 * 1024).pipe(
    Effect.mapError(metaError)
  );
}

export const authorizationUrl = (
  app: MetaApp,
  state: string,
  mode: MetaMode = "report"
) => {
  const url = new URL("https://www.facebook.com/" + version + "/dialog/oauth");
  url.search = new URLSearchParams({
    client_id: app.appId,
    redirect_uri: app.redirectUri,
    state,
    scope: metaAdsScope(mode),
    response_type: "code",
  }).toString();
  return url.href;
};

export const exchangeCode = (app: MetaApp, code: string) =>
  request(
    new URL(graph + "/oauth/access_token"),
    {
      method: "POST",
      body: new URLSearchParams({
        client_id: app.appId,
        client_secret: Redacted.value(app.secret),
        redirect_uri: app.redirectUri,
        code,
      }),
    },
    issued
  ).pipe(Effect.map((value) => Redacted.make(value.access_token)));

function debugToken<S extends Schema.Decoder<unknown, never>>(
  app: MetaApp,
  token: Redacted.Redacted<string>,
  schema: S
) {
  const url = new URL(graph + "/debug_token");
  url.searchParams.set("input_token", Redacted.value(token));
  return request(
    url,
    {
      headers: {
        authorization: "Bearer " + app.appId + "|" + Redacted.value(app.secret),
      },
    },
    schema
  );
}
export const inspectUserToken = Effect.fnUntraced(function* (
  app: MetaApp,
  token: Redacted.Redacted<string>,
  mode: MetaMode = "report"
) {
  const { data } = yield* debugToken(app, token, tokenInfo);
  if (
    data.app_id !== app.appId ||
    !metaAdsScope(mode)
      .split(",")
      .every((scope) => data.scopes.includes(scope))
  ) {
    return yield* metaError("denied");
  }
  const expiresAt =
    Math.min(data.expires_at, data.data_access_expires_at) * 1000;
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= Date.now() ||
    expiresAt > 8_640_000_000_000_000
  ) {
    return yield* metaError("expired");
  }
  return { subject: data.user_id, expiresAt };
});

const canManage = (value: typeof account.Type) =>
  value.account_status === 1 && value.user_tasks?.includes("ADVERTISE");
function project(value: typeof account.Type) {
  if (value.id !== "act_" + value.account_id) {
    return Effect.fail(metaError("invalid"));
  }
  return Effect.succeed({
    id: value.id,
    name: value.name,
    status: value.account_status,
    currency: value.currency,
    timeZone: value.timezone_name,
  });
}

export const nextMetaPage = Effect.fnUntraced(function* (
  value: (typeof page.Type)["paging"],
  after?: string
) {
  if (!value?.next) {
    return;
  }
  const cursor = value.cursors?.after;
  if (!cursor || cursor === after) {
    return yield* metaError("invalid");
  }
  return cursor;
});

function appProof(app: MetaApp, token: Redacted.Redacted<string>) {
  return Effect.promise(async () =>
    bytesToHex(
      await hmacSha256(Redacted.value(app.secret), Redacted.value(token))
    )
  );
}
const systemToken = Schema.Struct({
  data: Schema.Struct({
    ...tokenInfo.fields.data.fields,
    type: Schema.Literals(["SYSTEM USER", "SYSTEM_USER"]),
    data_access_expires_at: Schema.optional(Schema.Int),
  }),
});

export const metaPixelSender = Effect.fnUntraced(function* (
  app: MetaApp,
  token: Redacted.Redacted<string>,
  pixelId: string
) {
  if (
    !(
      Schema.is(MetaPixelId)(pixelId) &&
      Schema.is(opaque)(Redacted.value(token))
    )
  ) {
    return yield* metaError("invalid");
  }
  const { data } = yield* debugToken(app, token, systemToken);
  if (
    data.app_id !== app.appId ||
    !data.scopes.includes("ads_management") ||
    [data.expires_at, data.data_access_expires_at ?? 0].some(
      (value) => value !== 0 && value * 1000 <= Date.now()
    )
  ) {
    return yield* metaError("denied");
  }
  const proof = yield* appProof(app, token);
  const headers = { authorization: "Bearer " + Redacted.value(token) };
  const target = new URL(graph + "/" + pixelId);
  target.search = new URLSearchParams({
    fields: "id,name,is_unavailable",
    appsecret_proof: proof,
  }).toString();
  const current = yield* request(target, { headers }, pixel);
  if (current.id !== pixelId || current.is_unavailable) {
    return yield* metaError("denied");
  }
  return {
    subject: data.user_id,
    send: (fields: Record<string, string>) =>
      advertisingJson(
        new URL(graph + "/" + pixelId + "/events"),
        {
          method: "POST",
          headers,
          body: new URLSearchParams({ ...fields, appsecret_proof: proof }),
        },
        Schema.Struct({
          events_received: Schema.Literal(1),
          error: Schema.optional(Schema.Never),
        }),
        65_536,
        "denied"
      ),
  };
});
// Graph pagination URLs may contain credentials. Only the cursor can be
// carried into the next request, always against the original fixed endpoint.
export const metaAccounts = Effect.fnUntraced(function* (
  app: MetaApp,
  token: Redacted.Redacted<string>,
  mode: MetaMode = "report"
) {
  const proof = yield* appProof(app, token);
  const read = <S extends Schema.Decoder<unknown, never>>(
    path: string,
    params: Record<string, string>,
    schema: S
  ) => {
    const url = new URL(graph + "/" + path);
    url.search = new URLSearchParams({
      fields: mode === "manage" ? accountFields + ",user_tasks" : accountFields,
      appsecret_proof: proof,
      ...params,
    }).toString();
    return request(
      url,
      { headers: { authorization: "Bearer " + Redacted.value(token) } },
      schema
    );
  };
  const inventory = <S extends Schema.Decoder<unknown, never>>(
    edge: "campaigns" | "ads" | "adsets" | "adcreatives" | "adspixels",
    fields: string,
    schema: S
  ) =>
    Effect.fnUntraced(function* (accountId: string, after?: string) {
      if (!Schema.is(MetaAccountId)(accountId)) {
        return yield* metaError("invalid");
      }
      return yield* read(
        accountId + "/" + edge,
        { fields, limit: "25", ...(after ? { after } : {}) },
        schema
      );
    });
  const submit = Effect.fnUntraced(function* (
    draft: typeof MetaCampaignDraft.Type,
    validate: boolean
  ) {
    if (mode !== "manage" || !Schema.is(MetaAccountId)(draft.accountId)) {
      return yield* metaError("denied");
    }
    return yield* advertisingJson(
      new URL(graph + "/" + draft.accountId + "/campaigns"),
      {
        method: "POST",
        headers: { authorization: "Bearer " + Redacted.value(token) },
        body: new URLSearchParams({
          ...campaignFields(draft),
          appsecret_proof: proof,
          ...(validate
            ? { execution_options: JSON.stringify(["validate_only"]) }
            : {}),
        }),
      },
      Schema.Record(Schema.String, Schema.Unknown),
      512 * 1024,
      "invalid"
    ).pipe(Effect.mapError(metaError));
  });
  return {
    pixels: inventory("adspixels", "id,name,is_unavailable", pixelPage),
    createPausedCampaign: Effect.fnUntraced(function* (
      draft: typeof MetaCampaignDraft.Type
    ) {
      const result = yield* submit(draft, false);
      if (!Schema.is(digits)(result.id) || Object.keys(result).length !== 1) {
        return yield* metaError("uncertain");
      }
      return result.id;
    }),
    confirmPausedCampaign: Effect.fnUntraced(function* (
      draft: typeof MetaCampaignDraft.Type,
      id: string
    ) {
      if (mode !== "manage" || !Schema.is(digits)(id)) {
        return yield* metaError("denied");
      }
      const current = yield* read(
        id,
        {
          fields:
            "id,account_id,name,objective,lifetime_budget,buying_type,bid_strategy,status,effective_status,special_ad_categories,special_ad_category_country",
        },
        campaignReadback
      );
      const expected = campaignFields(draft);
      const observed = {
        ...current,
        special_ad_categories: JSON.stringify(
          [...current.special_ad_categories].sort()
        ),
        special_ad_category_country: JSON.stringify(
          [...(current.special_ad_category_country ?? [])].sort()
        ),
      };
      if (
        current.id !== id ||
        "act_" + current.account_id !== draft.accountId ||
        current.effective_status !== "PAUSED" ||
        (!draft.categoryCountries.length &&
          current.special_ad_category_country?.length) ||
        !Object.entries(expected).every(
          ([key, value]) => observed[key as keyof typeof observed] === value
        )
      ) {
        return yield* metaError("uncertain");
      }
    }),
    validateCampaign: Effect.fnUntraced(function* (
      draft: typeof MetaCampaignDraft.Type
    ) {
      const result = yield* submit(draft, true);
      if (result.success !== true || Object.keys(result).length !== 1) {
        return yield* metaError("invalid");
      }
      return campaignFields(draft);
    }),
    list: Effect.fnUntraced(function* (after?: string) {
      const result = yield* read(
        "me/adaccounts",
        { limit: "25", ...(after ? { after } : {}) },
        page
      );
      const next = yield* nextMetaPage(result.paging, after);
      const accounts = yield* Effect.forEach(
        mode === "manage" ? result.data.filter(canManage) : result.data,
        project
      );
      if (new Set(accounts.map((item) => item.id)).size !== accounts.length) {
        return yield* metaError("invalid");
      }
      return { accounts, next };
    }),
    campaigns: inventory(
      "campaigns",
      "account_id,id,name,status,effective_status,daily_budget,lifetime_budget,objective,buying_type,bid_strategy",
      campaignPage
    ),
    adSets: inventory(
      "adsets",
      "account_id,campaign_id,id,name,status,effective_status,daily_budget,lifetime_budget,optimization_goal,billing_event,targeting",
      adSetPage
    ),
    creatives: inventory("adcreatives", creativeFields, creativePage),
    ads: inventory(
      "ads",
      "account_id,campaign_id,adset_id,id,name,status,effective_status,creative{" +
        creativeFields +
        "}",
      adPage
    ),
    insights: Effect.fnUntraced(function* (
      query: typeof MetaReportRequest.Type,
      after?: string
    ) {
      if (!Schema.is(MetaAccountId)(query.accountId)) {
        return yield* metaError("invalid");
      }
      const fields = [
        "account_id",
        "account_currency",
        "date_start",
        "date_stop",
        "spend",
        "impressions",
        "clicks",
        "attribution_setting",
        "actions",
        "action_values",
        ...hierarchyFields[query.level],
      ];
      return yield* read(
        query.accountId + "/insights",
        {
          level: query.level,
          fields: fields.join(","),
          limit: "25",
          ...(query.breakdown ? { time_increment: "1" } : {}),
          time_range: JSON.stringify({
            since: query.since,
            until: query.until,
          }),
          ...(after ? { after } : {}),
        },
        insights
      );
    }),
    verify: Effect.fnUntraced(function* (id: string) {
      if (!Schema.is(MetaAccountId)(id)) {
        return yield* metaError("invalid");
      }
      const raw = yield* read(id, {}, account);
      if (mode === "manage" && !canManage(raw)) {
        return yield* metaError("denied");
      }
      const result = yield* project(raw);
      if (result.id !== id) {
        return yield* metaError("denied");
      }
      return result;
    }),
  };
});
