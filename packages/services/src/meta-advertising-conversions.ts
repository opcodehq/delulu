import {
  MetaAttemptId,
  MetaConversionEvent,
  MetaConversionHistory,
  type MetaConversionKey,
  type MetaConversionStatus,
  MetaDisconnect,
  MetaPixelId,
  type MetaPixelLink,
} from "@delulu/contracts/meta-advertising";
import { Clock, Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { digest } from "./advertising-session";
import { bytesToHex, hmacSha256 } from "./crypto";
import { metaError, metaPixelSender, nextMetaPage } from "./meta-advertising";
import {
  authorizeMeta,
  type MetaSession,
  pinnedApp,
  readMetaCursor,
  seal,
  unseal,
} from "./meta-advertising-attempt-store";
import {
  activeMetaGrant,
  lockMetaGrants,
  openMetaGrant,
} from "./meta-advertising-grants";

type Selection = typeof MetaDisconnect.Type;
type Link = typeof MetaPixelLink.Type;
type Key = typeof MetaConversionKey.Type;
type Event = typeof MetaConversionEvent.Type;
type State = typeof MetaConversionStatus.Type;
interface Configuration {
  pixelId: string;
  origin: string;
  partnerAgent: string;
  token: Redacted.Redacted<string>;
}
const pixelSettings = Schema.Struct({
  pixelId: MetaPixelId,
  origin: Schema.String.check(
    Schema.makeFilter((value) => {
      const url = URL.parse(value);
      return url?.protocol === "https:" && url.origin === value;
    })
  ),
  partnerAgent: Schema.String.check(
    Schema.isPattern(/^[a-zA-Z0-9_.-]{1,100}$/)
  ),
});
const boundPixel = Schema.Struct({
  ...pixelSettings.fields,
  binding: Schema.NonEmptyString,
  subject: Schema.NonEmptyString,
  token: Schema.NonEmptyString,
});
function binding(workspaceId: string, link: Link) {
  return JSON.stringify([
    "meta-pixel",
    workspaceId,
    link.accountId,
    link.grantId,
    link.pixelId,
    link.pixelRevision,
  ]);
}

// Only use account-scoped edges. A pixel ID and a working system credential
// alone cannot establish that the selected customer has access to this pixel.
const verifyPixel = Effect.fnUntraced(function* (
  input: MetaSession,
  selection: Selection,
  pixelId: string,
  token: Redacted.Redacted<string>
) {
  const { reader, grant, verify, recheck } = yield* openMetaGrant(
    input,
    selection,
    "manage"
  );
  yield* verify();
  const cursors = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = yield* reader.pixels(selection.accountId, after);
    const found = result.data.filter((item) => item.id === pixelId);
    if (found.length > 1) {
      return yield* metaError("invalid");
    }
    if (found.length) {
      if (found[0]?.is_unavailable) {
        return yield* metaError("denied");
      }
      yield* recheck();
      const app = yield* pinnedApp(input.workspaceId, grant);
      const sender = yield* metaPixelSender(app, token, pixelId);
      return { sender, recheck };
    }
    after = yield* nextMetaPage(result.paging, after);
    if (!after) {
      return yield* metaError("denied");
    }
    if (cursors.has(after)) {
      return yield* metaError("invalid");
    }
    cursors.add(after);
    yield* recheck();
  }
  return yield* metaError("unavailable");
});

// Provisioned by the private control plane. HTTP clients never receive or set
// a system token. Replacing an installation requires the prior revision.
export const installMetaPixel = Effect.fnUntraced(function* (
  input: MetaSession,
  selection: Selection,
  config: Configuration,
  previousRevision?: string
) {
  if (
    (previousRevision !== undefined &&
      !Schema.is(MetaAttemptId)(previousRevision)) ||
    !Schema.is(MetaDisconnect)(selection) ||
    !Schema.is(pixelSettings)(config)
  ) {
    return yield* metaError("invalid");
  }
  const { pixelId, origin, partnerAgent, token } = config;
  const { sender, recheck } = yield* verifyPixel(
    input,
    selection,
    pixelId,
    token
  );
  const { accountId, grantId } = selection;
  const link = {
    accountId,
    grantId,
    pixelId,
    pixelRevision: crypto.randomUUID(),
  };
  const encrypted = yield* seal({
    binding: binding(input.workspaceId, link),
    pixelId,
    origin,
    partnerAgent,
    subject: sender.subject,
    token: Redacted.value(token),
  });
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* authorizeMeta(input, true);
      yield* lockMetaGrants(input.workspaceId);
      yield* recheck();
      const saved =
        yield* sql`UPDATE meta_ad_accounts SET pixel_id=${pixelId},pixel_revision=${link.pixelRevision},encrypted_pixel=${encrypted}
   WHERE workspace_id=${input.workspaceId} AND account_id=${accountId} AND grant_id=${grantId}
   AND pixel_revision IS NOT DISTINCT FROM ${previousRevision ?? null}::uuid RETURNING account_id`;
      if (!saved.length) {
        return yield* metaError("conflict");
      }
      return link;
    })
  );
});

export const revokeMetaPixel = Effect.fnUntraced(function* (
  input: MetaSession,
  link: Link
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* authorizeMeta(input, true);
      yield* lockMetaGrants(input.workspaceId);
      const rows =
        yield* sql`UPDATE meta_ad_accounts SET pixel_id=NULL,pixel_revision=NULL,encrypted_pixel=NULL
  WHERE workspace_id=${input.workspaceId} AND account_id=${link.accountId} AND grant_id=${link.grantId}
   AND pixel_id=${link.pixelId} AND pixel_revision=${link.pixelRevision} RETURNING account_id`;
      return { revoked: rows.length === 1 };
    })
  );
});

const pixelRecord = Effect.fnUntraced(function* (
  input: MetaSession,
  query: Selection
) {
  const sql = yield* SqlClient.SqlClient;
  yield* authorizeMeta(input, true);
  const [row] = yield* sql<{
    pixelId: string | null;
    pixelRevision: string | null;
    encryptedPixel: string | null;
    currency: string;
  }>`SELECT a.pixel_id,a.pixel_revision,a.encrypted_pixel,a.currency
 ${activeMetaGrant(sql, input.workspaceId, query)} AND g.mode='manage'  FOR SHARE OF a,g,r`;
  if (!row) {
    return yield* metaError("denied");
  }
  return row;
});
export const metaPixelStatus = Effect.fnUntraced(function* (
  input: MetaSession,
  selection: Selection
) {
  const sql = yield* SqlClient.SqlClient;
  const { pixelId, pixelRevision } = yield* sql.withTransaction(
    pixelRecord(input, selection)
  );
  return pixelId && pixelRevision
    ? {
        accountId: selection.accountId,
        grantId: selection.grantId,
        pixelId,
        pixelRevision,
      }
    : null;
});
const linkedPixel = Effect.fnUntraced(function* (
  input: MetaSession,
  link: Link
) {
  const row = yield* pixelRecord(input, link);
  if (
    !row.encryptedPixel ||
    row.pixelId !== link.pixelId ||
    row.pixelRevision !== link.pixelRevision
  ) {
    return yield* metaError("conflict");
  }
  return { encrypted: row.encryptedPixel, currency: row.currency };
});
interface Delivery {
  accountId: string;
  grantId: string;
  pixelRevision: string;
  eventId: string;
  operatorId: string;
  fingerprint: string;
  eventName: State["eventName"];
  test: boolean;
  attempts: number;
  submittedAt: Date;
  phase: State["phase"];
  positionId: string;
}
function rows(sql: SqlClient.SqlClient) {
  return sql`SELECT sequence_id::text AS position_id,account_id,grant_id,pixel_revision,event_id,operator_id,fingerprint,event_name,test,attempts,submitted_at,
 CASE WHEN phase='sending' AND submitted_at<=clock_timestamp()-interval '60 seconds' THEN 'uncertain' ELSE phase END AS phase FROM meta_ad_conversions`;
}
function project(link: Link, row: Delivery): State {
  return {
    accountId: link.accountId,
    grantId: link.grantId,
    pixelId: link.pixelId,
    pixelRevision: link.pixelRevision,
    eventId: row.eventId,
    eventName: row.eventName,
    phase: row.phase,
    attempts: row.attempts,
    test: row.test,
    submittedAt: row.submittedAt.toISOString(),
  };
}
const findEvent = Effect.fnUntraced(function* (input: MetaSession, key: Key) {
  const sql = yield* SqlClient.SqlClient;
  const [row] =
    yield* sql<Delivery>`${rows(sql)} WHERE workspace_id=${input.workspaceId} AND pixel_id=${key.pixelId} AND event_id=${key.eventId}`;
  if (
    row &&
    (row.accountId !== key.accountId ||
      row.grantId !== key.grantId ||
      row.pixelRevision !== key.pixelRevision)
  ) {
    return yield* metaError("conflict");
  }
  return row;
});
export const metaConversionStatus = Effect.fnUntraced(function* (
  input: MetaSession,
  key: Key
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* linkedPixel(input, key);
      const row = yield* findEvent(input, key);
      if (!row) {
        return yield* metaError("invalid");
      }
      return project(key, row);
    })
  );
});

export const metaConversionHistory = Effect.fnUntraced(function* (
  input: MetaSession,
  query: typeof MetaConversionHistory.Type
) {
  if (!Schema.is(MetaConversionHistory)(query)) {
    return yield* metaError("invalid");
  }
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* linkedPixel(input, query);
      const key = yield* digest(
        JSON.stringify([
          "meta-events",
          binding(input.workspaceId, query),
          input.auth.userId,
        ])
      );
      const position = yield* readMetaCursor(key, query.cursor);
      const limit = query.limit ?? 25;
      const records =
        yield* sql<Delivery>`${rows(sql)} WHERE workspace_id=${input.workspaceId} AND account_id=${query.accountId}
 AND grant_id=${query.grantId} AND pixel_id=${query.pixelId} AND pixel_revision=${query.pixelRevision}
 ${position ? sql`AND sequence_id<${position}::bigint` : sql``} ORDER BY sequence_id DESC LIMIT ${limit + 1}`;
      const page = records.slice(0, limit);
      const nextCursor =
        records.length > limit
          ? yield* seal({ key, after: page[limit - 1]!.positionId })
          : null;
      return { events: page.map((row) => project(query, row)), nextCursor };
    })
  );
});

export const submitMetaConversion = Effect.fnUntraced(function* (
  input: MetaSession,
  request: Event
) {
  const event = yield* Schema.decodeUnknownEffect(MetaConversionEvent)(
    request,
    { onExcessProperty: "error" }
  ).pipe(Effect.mapError(() => metaError("invalid")));
  const sql = yield* SqlClient.SqlClient;
  const { encrypted, currency, prior } = yield* sql.withTransaction(
    Effect.gen(function* () {
      const link = yield* linkedPixel(input, event);
      return { ...link, prior: yield* findEvent(input, event) };
    })
  );
  const config = yield* unseal(encrypted);
  if (
    !Schema.is(boundPixel)(config) ||
    config.binding !== binding(input.workspaceId, event) ||
    config.pixelId !== event.pixelId
  ) {
    return yield* metaError("denied");
  }
  const url = URL.parse(event.sourceUrl);
  if (
    currency !== event.currency ||
    url?.origin !== config.origin ||
    url.href !== config.origin + url.pathname ||
    url.href !== event.sourceUrl
  ) {
    return yield* metaError("invalid");
  }
  const test = event.action === "SEND_TEST_EVENT";
  const fields = {
    data: JSON.stringify([
      {
        event_id: event.eventId,
        event_name: event.eventName,
        event_time: Math.floor(event.occurredAt / 1000),
        action_source: "website",
        event_source_url: event.sourceUrl,
        user_data: {
          em: [yield* digest(event.email.trim().toLowerCase())],
          client_user_agent: event.userAgent,
        },
        custom_data: { value: event.value, currency: event.currency },
      },
    ]),
    partner_agent: config.partnerAgent,
    ...(test ? { test_event_code: event.testEventCode } : {}),
  };
  const fingerprint = bytesToHex(
    yield* Effect.promise(() =>
      hmacSha256(
        config.token,
        JSON.stringify([config.binding, event.occurredAt, fields])
      )
    )
  );
  const operator = input.auth.userId;
  if (prior) {
    if (prior.operatorId !== operator || prior.fingerprint !== fingerprint) {
      return yield* metaError("conflict");
    }
    if (prior.phase !== "rejected") {
      return project(event, prior);
    }
  }
  const now = yield* Clock.currentTimeMillis;
  if (event.occurredAt > now || now - event.occurredAt >= 7 * 86_400_000) {
    return yield* metaError("invalid");
  }
  const { sender, recheck } = yield* verifyPixel(
    input,
    event,
    event.pixelId,
    Redacted.make(config.token)
  );
  if (sender.subject !== config.subject) {
    return yield* metaError("denied");
  }
  // Only the caller that claims the observed attempt may send. A late
  // concurrent request must not retry a rejection it never observed.
  const claim = yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* recheck();
      const current = yield* linkedPixel(input, event);
      if (current.encrypted !== encrypted || current.currency !== currency) {
        return yield* metaError("conflict");
      }
      const [saved] = yield* sql<{
        attempts: number;
      }>`INSERT INTO meta_ad_conversions AS c
  (workspace_id,account_id,grant_id,pixel_id,pixel_revision,event_id,event_name,test,operator_id,fingerprint,phase)
  VALUES(${input.workspaceId},${event.accountId},${event.grantId},${event.pixelId},${event.pixelRevision},${event.eventId},${event.eventName},${test},${operator},${fingerprint},'sending')
  ON CONFLICT(workspace_id,pixel_id,event_id) DO UPDATE SET phase='sending',attempts=c.attempts+1,submitted_at=clock_timestamp()
  WHERE c.phase='rejected' AND c.fingerprint=excluded.fingerprint AND c.operator_id=excluded.operator_id AND c.attempts=${prior?.attempts ?? 0} RETURNING attempts`;
      if (saved) {
        return { attempt: saved.attempts };
      }
      const row = yield* findEvent(input, event);
      if (
        !row ||
        row.operatorId !== operator ||
        row.fingerprint !== fingerprint
      ) {
        return yield* metaError("conflict");
      }
      return { existing: project(event, row) };
    })
  );
  if (claim.existing) {
    return claim.existing;
  }
  const result = yield* sender.send(fields).pipe(Effect.result);
  const phase =
    result._tag === "Success"
      ? "accepted"
      : result.failure === "denied"
        ? "rejected"
        : "uncertain";
  yield* sql`UPDATE meta_ad_conversions SET phase=${phase} WHERE workspace_id=${input.workspaceId}
 AND pixel_id=${event.pixelId} AND event_id=${event.eventId} AND fingerprint=${fingerprint}
 AND attempts=${claim.attempt} AND phase='sending'`;
  return yield* metaConversionStatus(input, event);
});
