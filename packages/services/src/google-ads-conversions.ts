import {
  GoogleConversionEvent,
  GoogleConversionHistory,
  type GoogleConversionKey,
  type GoogleConversionStatus,
  SubmitGoogleConversion,
} from "@delulu/contracts/google-advertising";
import { Clock, Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { advertisingJson } from "./advertising-http";
import { type AdvertisingSession, digest } from "./advertising-session";
import { type GoogleAdsCredentials, googleAdsFailure } from "./google-ads";
import {
  credentialsFor,
  loadAccount,
  recheckAccount,
  type SavedAccount,
} from "./google-ads-grants";
import { googleConversionActions } from "./google-ads-reports";
import { grantBinding, readCursor, seal } from "./google-ads-store";

type Key = typeof GoogleConversionKey.Type;
type Event = typeof GoogleConversionEvent.Type;
type State = typeof GoogleConversionStatus.Type;
interface Row {
  attempts: number;
  grantId: string;
  operatorId: string;
  fingerprint: string;
  phase: State["phase"];
  requestId: string | null;
  errors: State["errors"];
  warnings: boolean;
  validatedAt: Date;
  submittedAt: Date | null;
}

function conversionRows(sql: SqlClient.SqlClient) {
  return sql`SELECT sequence_id::text AS position_id,event_id,attempts,grant_id,operator_id,fingerprint,request_id,errors,warnings,validated_at,submitted_at,
 CASE WHEN phase='validated' AND validated_at<=clock_timestamp()-interval '10 minutes' THEN 'expired'
      WHEN phase='sending' AND submitted_at<=clock_timestamp()-interval '60 seconds' THEN 'uncertain'
      ELSE phase END AS phase
 FROM google_ad_conversions`;
}

const readRecord = Effect.fnUntraced(function* (
  workspaceId: string,
  key: Key,
  lock = false
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] =
    yield* sql<Row>`${conversionRows(sql)} WHERE workspace_id=${workspaceId} AND customer_id=${key.customerId}
 AND action_id=${key.actionId} AND event_id=${key.eventId} ${lock ? sql`FOR UPDATE` : sql``}`;
  if (row && row.grantId !== key.grantId) {
    return yield* googleAdsFailure("conflict");
  }
  return row;
});

function project(key: Key, row: Row): State {
  return {
    customerId: key.customerId,
    grantId: key.grantId,
    actionId: key.actionId,
    eventId: key.eventId,
    phase: row.phase,
    errors: row.errors,
    attempts: row.attempts,
    warnings: row.warnings,
    validatedAt: row.validatedAt.toISOString(),
    submittedAt: row.submittedAt?.toISOString() ?? null,
  };
}

function destination(account: SavedAccount, key: Key) {
  const ads = (accountId: string) => ({
    accountType: "GOOGLE_ADS" as const,
    accountId,
  });
  return {
    operatingAccount: ads(account.customerId),
    loginAccount: ads(account.loginCustomerId ?? account.customerId),
    productDestinationId: key.actionId,
  };
}

function requestBody(account: SavedAccount, event: Event) {
  return {
    destinations: [destination(account, event)],
    encoding: "HEX",
    events: [
      {
        transactionId: event.eventId,
        eventSource: "WEB",
        eventTimestamp: new Date(event.occurredAt).toISOString(),
        adIdentifiers: { gclid: event.gclid },
        conversionValue: event.value,
        currency: event.currency,
        consent: {
          adUserData: "CONSENT_GRANTED",
          adPersonalization:
            event.adPersonalization === "granted"
              ? "CONSENT_GRANTED"
              : "CONSENT_DENIED",
        },
      },
    ],
  };
}

const requestId = Schema.String.check(Schema.isPattern(/^[!-~]{1,1024}$/));
const api = "https://datamanager.googleapis.com/v1/";
function headers(credentials: GoogleAdsCredentials) {
  return {
    authorization: "Bearer " + Redacted.value(credentials.accessToken),
    "content-type": "application/json",
  };
}

const prepare = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  event: Event,
  submit: boolean
) {
  if (
    !Schema.is(GoogleConversionEvent)(event) ||
    event.occurredAt > (yield* Clock.currentTimeMillis)
  ) {
    return yield* googleAdsFailure("invalid");
  }
  const account = yield* loadAccount(input, event);
  if (account.currency !== event.currency) {
    return yield* googleAdsFailure("invalid");
  }
  const body = requestBody(account, event);
  const fingerprint = yield* digest(
    JSON.stringify([grantBinding(account), body])
  );
  const record = yield* readRecord(input.workspaceId, event);
  if (
    record &&
    (record.fingerprint !== fingerprint ||
      record.operatorId !== input.auth.userId)
  ) {
    return yield* googleAdsFailure("conflict");
  }
  if (record && !["validated", "expired", "rejected"].includes(record.phase)) {
    return { existing: project(event, record) } as const;
  }
  if (submit && record?.phase !== "validated") {
    return yield* googleAdsFailure("conflict");
  }
  const credentials = yield* credentialsFor(input, account, "measurement");
  const page = yield* googleConversionActions(
    credentials,
    account,
    undefined,
    event.actionId
  );
  const action = page.conversionActions[0];
  if (
    page.nextPageToken ||
    page.conversionActions.length !== 1 ||
    action?.id !== event.actionId ||
    action.ownerCustomerId !== account.customerId ||
    action.status !== "ENABLED" ||
    action.type !== "UPLOAD_CLICKS"
  ) {
    return yield* googleAdsFailure("denied");
  }
  yield* recheckAccount(input, account, page.account);
  return { account, credentials, fingerprint, body } as const;
});

const recordValidation = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  event: Event,
  account: SavedAccount,
  fingerprint: string
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const active = yield* loadAccount(input, event, true);
      if (grantBinding(active) !== grantBinding(account)) {
        return yield* googleAdsFailure("conflict");
      }
      yield* sql`INSERT INTO google_ad_conversions AS c
    (workspace_id,customer_id,action_id,event_id,grant_id,operator_id,fingerprint,phase)
    VALUES (${input.workspaceId},${event.customerId},${event.actionId},${event.eventId},${event.grantId},${input.auth.userId},${fingerprint},'validated')
    ON CONFLICT (workspace_id,customer_id,action_id,event_id) DO UPDATE
    SET phase='validated',validated_at=clock_timestamp(),submitted_at=NULL
    WHERE c.phase IN ('validated','rejected') AND c.fingerprint=excluded.fingerprint AND c.operator_id=excluded.operator_id`;
      const record = yield* readRecord(input.workspaceId, event);
      if (
        !record ||
        record.fingerprint !== fingerprint ||
        record.operatorId !== input.auth.userId
      ) {
        return yield* googleAdsFailure("conflict");
      }
      return project(event, record);
    })
  );
});

export const validateGoogleConversion = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  event: Event
) {
  const plan = yield* prepare(input, event, false);
  if (plan.existing) {
    return plan.existing;
  }
  yield* advertisingJson(
    new URL(api + "events:ingest"),
    {
      method: "POST",
      headers: headers(plan.credentials),
      body: JSON.stringify({ ...plan.body, validateOnly: true }),
    },
    Schema.Struct({
      error: Schema.optional(Schema.Never),
      requestId: Schema.optional(requestId),
    }),
    65_536,
    "invalid"
  ).pipe(Effect.mapError(googleAdsFailure));
  return yield* recordValidation(input, event, plan.account, plan.fingerprint);
});

export const submitGoogleConversion = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  event: typeof SubmitGoogleConversion.Type
) {
  if (!Schema.is(SubmitGoogleConversion)(event)) {
    return yield* googleAdsFailure("invalid");
  }
  const plan = yield* prepare(input, event, true);
  if (plan.existing) {
    return plan.existing;
  }
  const sql = yield* SqlClient.SqlClient;
  const existing = yield* sql.withTransaction(
    Effect.gen(function* () {
      const active = yield* loadAccount(input, event, true);
      const row = yield* readRecord(input.workspaceId, event, true);
      if (
        !row ||
        row.operatorId !== input.auth.userId ||
        row.fingerprint !== plan.fingerprint ||
        grantBinding(active) !== grantBinding(plan.account)
      ) {
        return yield* googleAdsFailure("conflict");
      }
      if (row.phase !== "validated") {
        return project(event, row);
      }
      yield* sql`UPDATE google_ad_conversions SET phase='sending',attempts=attempts+1,submitted_at=clock_timestamp()
   WHERE workspace_id=${input.workspaceId} AND customer_id=${event.customerId} AND action_id=${event.actionId} AND event_id=${event.eventId}`;
      return null;
    })
  );
  if (existing) {
    return existing;
  }
  // Only a definitive rejection permits another validation. A lost or malformed
  // acknowledgement may have delivered the event, so never issue another POST.
  const result = yield* advertisingJson(
    new URL(api + "events:ingest"),
    {
      method: "POST",
      headers: headers(plan.credentials),
      body: JSON.stringify({ ...plan.body, validateOnly: false }),
    },
    Schema.Struct({ error: Schema.optional(Schema.Never), requestId }),
    65_536,
    "denied"
  ).pipe(Effect.result);
  const phase =
    result._tag === "Success"
      ? "accepted"
      : result.failure === "denied"
        ? "rejected"
        : "uncertain";
  const receipt = result._tag === "Success" ? result.success.requestId : null;
  yield* sql`UPDATE google_ad_conversions SET phase=${phase},request_id=${receipt}
 WHERE workspace_id=${input.workspaceId} AND customer_id=${event.customerId} AND action_id=${event.actionId}
 AND event_id=${event.eventId} AND phase='sending' AND fingerprint=${plan.fingerprint}`;
  yield* recheckAccount(input, plan.account, plan.account);
  const saved = yield* readRecord(input.workspaceId, event);
  if (!saved) {
    return yield* googleAdsFailure("uncertain");
  }
  return project(event, saved);
});

function diagnostic(reason: string): State["errors"][number] {
  switch (reason) {
    case "PROCESSING_ERROR_REASON_INVALID_GCLID":
      return "invalid_click";
    case "PROCESSING_ERROR_REASON_DUPLICATE_GCLID":
    case "PROCESSING_ERROR_REASON_DUPLICATE_TRANSACTION_ID":
      return "duplicate";
    case "PROCESSING_ERROR_REASON_EVENT_TOO_OLD":
      return "too_old";
    case "PROCESSING_ERROR_REASON_DENIED_CONSENT":
    case "PROCESSING_ERROR_REASON_NO_CONSENT":
    case "PROCESSING_ERROR_REASON_UNKNOWN_CONSENT":
      return "consent";
    default:
      return "other";
  }
}
const phases = {
  SUCCESS: "succeeded",
  FAILED: "failed",
  PARTIAL_SUCCESS: "partial",
  PROCESSING: "processing",
  REQUEST_STATUS_UNKNOWN: "accepted",
} as const;
export const googleConversionStatus = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key
) {
  const account = yield* loadAccount(input, key);
  const record = yield* readRecord(input.workspaceId, key);
  if (!record) {
    return yield* googleAdsFailure("invalid");
  }
  if (
    !(record.requestId && ["accepted", "processing"].includes(record.phase))
  ) {
    return project(key, record);
  }
  const credentials = yield* credentialsFor(input, account, "measurement");
  const url = new URL(api + "requestStatus:retrieve");
  url.searchParams.set("requestId", record.requestId);
  const expected = destination(account, key);
  const customer = (id: string) =>
    Schema.Struct({
      accountType: Schema.Literal("GOOGLE_ADS"),
      accountId: Schema.Literal(id),
    });
  const response = yield* advertisingJson(
    url,
    { method: "GET", headers: headers(credentials) },
    Schema.Struct({
      error: Schema.optional(Schema.Never),
      requestStatusPerDestination: Schema.Tuple([
        Schema.Struct({
          destination: Schema.Struct({
            operatingAccount: customer(expected.operatingAccount.accountId),
            loginAccount: customer(expected.loginAccount.accountId),
            productDestinationId: Schema.Literal(key.actionId),
          }),
          requestStatus: Schema.Literals([
            "SUCCESS",
            "FAILED",
            "PARTIAL_SUCCESS",
            "PROCESSING",
            "REQUEST_STATUS_UNKNOWN",
          ]),
          errorInfo: Schema.optional(
            Schema.Struct({
              errorCounts: Schema.optional(
                Schema.Array(Schema.Struct({ reason: Schema.NonEmptyString }))
              ),
            })
          ),
          warningInfo: Schema.optional(Schema.Unknown),
        }),
      ]),
    }),
    65_536
  ).pipe(Effect.mapError(googleAdsFailure));
  const status = response.requestStatusPerDestination[0];
  const phase = phases[status.requestStatus];
  if (status.errorInfo && phase !== "failed" && phase !== "partial") {
    return yield* googleAdsFailure("invalid");
  }
  const errors = [
    ...new Set(
      status.errorInfo?.errorCounts?.map(({ reason }) => diagnostic(reason))
    ),
  ];
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE google_ad_conversions SET phase=${phase},errors=${JSON.stringify(errors)}::jsonb,warnings=${status.warningInfo !== undefined}
 WHERE workspace_id=${input.workspaceId} AND customer_id=${key.customerId} AND action_id=${key.actionId}
 AND event_id=${key.eventId} AND request_id=${record.requestId} AND phase IN ('accepted','processing')
 AND NOT (phase='processing' AND ${phase}='accepted')`;
  yield* recheckAccount(input, account, account);
  const saved = yield* readRecord(input.workspaceId, key);
  if (!saved) {
    return yield* googleAdsFailure("conflict");
  }
  return project(key, saved);
});

// History reads are local. Polling a particular accepted event is explicit.
export const googleConversionHistory = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  query: typeof GoogleConversionHistory.Type
) {
  if (!Schema.is(GoogleConversionHistory)(query)) {
    return yield* googleAdsFailure("invalid");
  }
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const account = yield* loadAccount(input, query, true);
      const key = yield* digest(
        JSON.stringify([
          "conversion-history",
          grantBinding(account),
          input.auth.userId,
          query.actionId,
        ])
      );
      const position = yield* readCursor(key, query.cursor);
      const limit = query.limit ?? 25;
      const rows = yield* sql<
        Row & { positionId: string; eventId: string }
      >`${conversionRows(sql)} WHERE workspace_id=${input.workspaceId}
 AND customer_id=${account.customerId} AND grant_id=${account.grantId} AND action_id=${query.actionId}
 ${position ? sql`AND sequence_id<${position}::bigint` : sql``}
 ORDER BY sequence_id DESC LIMIT ${limit + 1}`;
      const page = rows.slice(0, limit);
      const nextCursor =
        rows.length > limit
          ? yield* seal({ key, after: page[limit - 1]!.positionId })
          : null;
      return {
        events: page.map((row) =>
          project({ ...query, eventId: row.eventId }, row)
        ),
        nextCursor,
      };
    })
  );
});
