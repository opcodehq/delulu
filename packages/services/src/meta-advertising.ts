import {
  MetaAccountId,
  MetaCount,
  type MetaReportRequest,
  MetaSpend,
} from "@delulu/contracts/meta-advertising";
import { Effect, Redacted, Schema } from "effect";
import { readBoundedJson } from "./bounded-json";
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
const page = Schema.Struct({
  data: Schema.Array(account).check(Schema.isMaxLength(25)),
  paging,
});
const creativePage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      account_id: digits,
      id: digits,
      name: Schema.optional(Schema.NullOr(Schema.String)),
      status: Schema.optional(Schema.NullOr(Schema.String)),
      object_type: Schema.optional(Schema.NullOr(Schema.String)),
    })
  ).check(Schema.isMaxLength(25)),
  paging,
});
const insights = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      account_id: digits,
      account_currency: account.fields.currency,
      date_start: Schema.String,
      date_stop: Schema.String,
      campaign_id: Schema.optional(digits),
      campaign_name: Schema.optional(Schema.String),
      adset_id: Schema.optional(digits),
      adset_name: Schema.optional(Schema.String),
      ad_id: Schema.optional(digits),
      ad_name: Schema.optional(Schema.String),
      spend: Schema.optional(Schema.NullOr(MetaSpend)),
      impressions: Schema.optional(Schema.NullOr(MetaCount)),
      clicks: Schema.optional(Schema.NullOr(MetaCount)),
      attribution_setting: Schema.optional(Schema.NullOr(Schema.String)),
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
  return Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw metaError(
          [401, 403].includes(response.status) ? "denied" : "unavailable"
        );
      }
      return await readBoundedJson(response, 512 * 1024);
    },
    catch: (cause) =>
      cause instanceof MetaAdsError ? cause : metaError("unavailable"),
  }).pipe(
    Effect.flatMap((value) => Schema.decodeUnknownEffect(schema)(value)),
    Effect.mapError((error) =>
      error instanceof MetaAdsError ? error : metaError("invalid")
    )
  );
}

export const authorizationUrl = (app: MetaApp, state: string) => {
  const url = new URL("https://www.facebook.com/" + version + "/dialog/oauth");
  url.search = new URLSearchParams({
    client_id: app.appId,
    redirect_uri: app.redirectUri,
    state,
    scope: "ads_read",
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

export const inspectUserToken = Effect.fnUntraced(function* (
  app: MetaApp,
  token: Redacted.Redacted<string>
) {
  const url = new URL(graph + "/debug_token");
  url.searchParams.set("input_token", Redacted.value(token));
  const { data } = yield* request(
    url,
    {
      headers: {
        authorization: "Bearer " + app.appId + "|" + Redacted.value(app.secret),
      },
    },
    tokenInfo
  );
  if (data.app_id !== app.appId || !data.scopes.includes("ads_read")) {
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

// Graph pagination URLs may contain credentials. Only the cursor can be
// carried into the next request, always against the original fixed endpoint.
export const metaAccounts = Effect.fnUntraced(function* (
  app: MetaApp,
  token: Redacted.Redacted<string>
) {
  const proof = bytesToHex(
    yield* Effect.promise(() =>
      hmacSha256(Redacted.value(app.secret), Redacted.value(token))
    )
  );
  const read = <S extends Schema.Decoder<unknown, never>>(
    path: string,
    params: Record<string, string>,
    schema: S
  ) => {
    const url = new URL(graph + "/" + path);
    url.search = new URLSearchParams({
      fields: accountFields,
      appsecret_proof: proof,
      ...params,
    }).toString();
    return request(
      url,
      { headers: { authorization: "Bearer " + Redacted.value(token) } },
      schema
    );
  };
  return {
    list: Effect.fnUntraced(function* (after?: string) {
      const result = yield* read(
        "me/adaccounts",
        { limit: "25", ...(after ? { after } : {}) },
        page
      );
      const next = yield* nextMetaPage(result.paging, after);
      const accounts = yield* Effect.forEach(result.data, project);
      if (new Set(accounts.map((item) => item.id)).size !== accounts.length) {
        return yield* metaError("invalid");
      }
      return { accounts, next };
    }),
    creatives: Effect.fnUntraced(function* (accountId: string, after?: string) {
      if (!Schema.is(MetaAccountId)(accountId)) {
        return yield* metaError("invalid");
      }
      return yield* read(
        accountId + "/adcreatives",
        {
          fields: "account_id,id,name,status,object_type",
          limit: "25",
          ...(after ? { after } : {}),
        },
        creativePage
      );
    }),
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
        ...hierarchyFields[query.level],
      ];
      return yield* read(
        query.accountId + "/insights",
        {
          level: query.level,
          fields: fields.join(","),
          limit: "25",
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
      const result = yield* project(yield* read(id, {}, account));
      if (result.id !== id) {
        return yield* metaError("denied");
      }
      return result;
    }),
  };
});
