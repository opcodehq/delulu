export { domainRegistry, domainSnapshot } from "./brand-registry";

import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@delulu/contracts";
import type { AuthContext } from "@delulu/core";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  brandHostname,
  type DomainCheck,
  type DomainPolicy,
  inspectDomain,
} from "./brand-domain-check";
import {
  type BrandPresentationRow,
  toBrandPresentation,
} from "./brand-presentation";
import { requireFirstPartySession } from "./first-party-session";

interface Owner {
  readonly auth: AuthContext;
  readonly agencyId: string;
}
export interface DomainRegistry extends DomainPolicy {
  readonly hostnameIds: ReadonlyMap<string, string>;
}
export interface DomainOperator extends DomainRegistry {
  readonly token: DomainCheck["token"];
}
export interface Claim {
  id: string;
  hostname: string;
  proof: string;
  checkedAt: Date | null;
  checkFailed: boolean;
  ownership: boolean;
  routing: boolean;
  hostnameActive: boolean;
  certificateActive: boolean;
  verifiedUntil: Date | null;
  revokedAt: Date | null;
}
const uuid = Schema.is(Schema.String.check(Schema.isUUID(4)));
const missing = () =>
  new NotFoundError({ resource: "domain", message: "Domain claim not found" });
const conflict = () =>
  new ConflictError({
    resource: "domain",
    message: "Domain claim changed or the hostname is already verified",
  });
const fields = (sql: SqlClient.SqlClient) =>
  sql`id,hostname,proof,checked_at,check_failed,ownership,routing,hostname_active,certificate_active,verified_until,revoked_at`;
const authorize = Effect.fnUntraced(function* ({ auth, agencyId }: Owner) {
  yield* requireFirstPartySession(auth);
  const sql = yield* SqlClient.SqlClient;
  const [brand] = yield* sql<{
    id: string;
  }>`SELECT b.id FROM brands b JOIN agency_members m ON b.agency_id=m.agency_id
    WHERE m.agency_id=${agencyId} AND m.user_id=${auth.userId} AND m.role='owner' FOR SHARE OF m,b`;
  if (!brand) {
    return yield* new ForbiddenError({ message: "Agency ownership required" });
  }
  return brand.id;
});

export const claimDomain = Effect.fn("BrandDomain.claim")(function* (
  owner: Owner,
  value: string,
  policy: DomainPolicy
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const brandId = yield* authorize(owner);
      const hostname = brandHostname(value, policy);
      if (!hostname) {
        return yield* new ValidationError({
          message: "Invalid brand hostname",
          issues: [
            {
              path: "hostname",
              message: "Use a dedicated subdomain outside the platform domain",
            },
          ],
        });
      }
      yield* sql`INSERT INTO brand_domain_claims(id,brand_id,hostname,proof,created_by)
      VALUES(${crypto.randomUUID()},${brandId},${hostname},${crypto.randomUUID()},${owner.auth.userId})
      ON CONFLICT (brand_id,hostname) WHERE revoked_at IS NULL DO NOTHING`;
      const [claim] =
        yield* sql<Claim>`SELECT ${fields(sql)} FROM brand_domain_claims
      WHERE brand_id=${brandId} AND hostname=${hostname} AND revoked_at IS NULL`;
      if (!claim) {
        return yield* conflict();
      }
      return claim;
    })
  );
});

export const listDomains = Effect.fn("BrandDomain.list")(function* (
  owner: Owner,
  after?: string
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const brandId = yield* authorize(owner);
      let boundary = sql``;
      if (after !== undefined) {
        if (!uuid(after)) {
          return yield* missing();
        }
        const [anchor] = yield* sql<{
          hostname: string;
        }>`SELECT hostname FROM brand_domain_claims
        WHERE brand_id=${brandId} AND id=${after} AND revoked_at IS NULL FOR SHARE`;
        if (!anchor) {
          return yield* missing();
        }
        boundary = sql`AND hostname>${anchor.hostname}`;
      }
      const rows =
        yield* sql<Claim>`SELECT ${fields(sql)} FROM brand_domain_claims
      WHERE brand_id=${brandId} AND revoked_at IS NULL ${boundary} ORDER BY hostname LIMIT 11`;
      return {
        agencyId: owner.agencyId,
        items: rows.slice(0, 10),
        nextCursor: rows.length > 10 ? rows[9]!.id : null,
      };
    })
  );
});

export const domainStatus = Effect.fn("BrandDomain.status")(function* (
  owner: Owner,
  id: string
) {
  if (!uuid(id)) {
    return yield* missing();
  }
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const brandId = yield* authorize(owner);
      const [claim] =
        yield* sql<Claim>`SELECT ${fields(sql)} FROM brand_domain_claims WHERE brand_id=${brandId} AND id=${id}`;
      if (!claim) {
        return yield* missing();
      }
      return claim;
    })
  );
});

export const revokeDomain = Effect.fn("BrandDomain.revoke")(function* (
  owner: Owner,
  id: string
) {
  if (!uuid(id)) {
    return yield* missing();
  }
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const brandId = yield* authorize(owner);
      const [claim] = yield* sql<Claim>`UPDATE brand_domain_claims
      SET verified_until=NULL,recheck_at=NULL,revoked_at=coalesce(revoked_at,clock_timestamp()),
      revoked_by=CASE WHEN revoked_at IS NULL THEN ${owner.auth.userId} ELSE revoked_by END
      WHERE brand_id=${brandId} AND id=${id} RETURNING ${fields(sql)}`;
      if (!claim) {
        return yield* missing();
      }
      return claim;
    })
  );
});

// Cloudflare identifiers and the API token come from operator configuration.
// Do not hold a database transaction open while waiting on DNS or Cloudflare.
export const refreshDomain = Effect.fn("BrandDomain.refresh")(function* (
  owner: Owner,
  id: string,
  config: DomainOperator
) {
  if (!uuid(id)) {
    return yield* missing();
  }
  const sql = yield* SqlClient.SqlClient;
  const attempt = yield* sql.withTransaction(
    Effect.gen(function* () {
      const brandId = yield* authorize(owner);
      const [row] = yield* sql<{
        hostname: string;
        proof: string;
        generation: string;
        started: Date;
      }>`
      UPDATE brand_domain_claims SET generation=generation+1,
        recheck_at=CASE WHEN recheck_at IS NOT NULL THEN clock_timestamp()+interval '1 minute' END
      WHERE id=${id} AND brand_id=${brandId} AND revoked_at IS NULL
      RETURNING hostname,proof,generation::text AS generation,clock_timestamp() AS started`;
      if (!row) {
        return yield* missing();
      }
      return row;
    })
  );
  return yield* completeCheck({ ...attempt, id }, config, { owner });
});

interface CheckAttempt {
  id: string;
  hostname: string;
  proof: string;
  started: Date;
  generation: string;
}

// Only a successful owner-initiated check can enroll a claim. Claim due rows
// atomically and release locks before the provider reads. A crashed tick
// becomes eligible again without extending routing.
export const recheckDomains = Effect.fn("BrandDomain.recheck")(function* (
  config: DomainOperator
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM brand_connection_receipts WHERE state_hash IN (
    SELECT state_hash FROM brand_connection_receipts WHERE expires_at<=now() ORDER BY expires_at LIMIT 1000
  )`;
  const bindings = JSON.stringify(
    Object.fromEntries(
      [...config.hostnameIds].filter(
        ([host]) => brandHostname(host, config) === host
      )
    )
  );
  const attempts = yield* sql<CheckAttempt & { brandId: string }>`
    WITH due AS (
      SELECT id FROM brand_domain_claims
      WHERE revoked_at IS NULL AND recheck_at <= now()
        AND routing_target=${config.target} AND zone_id=${config.zoneId}
        AND provider_id=(${bindings}::jsonb ->> hostname)
      ORDER BY recheck_at,id LIMIT 8 FOR UPDATE SKIP LOCKED
    )
    UPDATE brand_domain_claims c SET generation=generation+1,
      recheck_at=clock_timestamp()+interval '1 minute'
    FROM due WHERE c.id=due.id
    RETURNING c.id,c.brand_id,c.hostname,c.proof,c.generation::text AS generation,clock_timestamp() AS started`;
  yield* Effect.forEach(
    attempts,
    (attempt) =>
      completeCheck(attempt, config, { brandId: attempt.brandId }).pipe(
        Effect.catchTag("ConflictError", () => Effect.void)
      ),
    { concurrency: 2, discard: true }
  );
});

const completeCheck = Effect.fnUntraced(function* (
  attempt: CheckAttempt,
  config: DomainOperator,
  authority: { owner: Owner } | { brandId: string }
) {
  const sql = yield* SqlClient.SqlClient;
  const { id, hostname, proof, started, generation } = attempt;
  const hostnameId = config.hostnameIds.get(hostname);
  const check = hostnameId
    ? yield* Effect.tryPromise({
        try: (signal) =>
          inspectDomain({ ...config, hostnameId }, hostname, proof, signal),
        catch: () => new Error("Domain check unavailable"),
      }).pipe(Effect.catch(() => Effect.succeed(null)))
    : null;
  const ready =
    check?.ownership &&
    check.routing &&
    check.hostnameActive &&
    check.certificateActive;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const brandId =
        "owner" in authority
          ? yield* authorize(authority.owner)
          : authority.brandId;
      // Serialize transfers across brands, including the first verification.
      yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${hostname},0))`;
      if (ready) {
        if ("owner" in authority) {
          yield* sql`UPDATE brand_domain_claims SET verified_until=NULL,recheck_at=NULL,revoked_at=clock_timestamp()
        WHERE hostname=${hostname} AND id<>${id} AND (verified_until<=clock_timestamp() OR (verified_until IS NULL AND recheck_at IS NOT NULL))`;
        }
        const active =
          yield* sql`SELECT id FROM brand_domain_claims WHERE hostname=${hostname} AND id<>${id} AND verified_until IS NOT NULL`;
        if (active.length) {
          return yield* conflict();
        }
      }
      const [claim] =
        yield* sql<Claim>`UPDATE brand_domain_claims SET checked_at=${started},check_failed=${!check},
      routing_target=${config.target},zone_id=${config.zoneId},provider_id=${hostnameId ?? null},
      ownership=${check?.ownership ?? false},routing=${check?.routing ?? false},
      hostname_active=${check?.hostnameActive ?? false},certificate_active=${check?.certificateActive ?? false},
      recheck_at=CASE WHEN ${!!ready} THEN ${started}::timestamptz+interval '2 minutes'
        WHEN ${!check} AND recheck_at IS NOT NULL AND provider_id=${hostnameId ?? null}
          AND zone_id=${config.zoneId} AND routing_target=${config.target}
          THEN clock_timestamp()+interval '1 minute' END,
      verified_until=CASE WHEN ${!!ready} THEN ${started}::timestamptz+interval '5 minutes' END
      WHERE brand_id=${brandId} AND id=${id} AND revoked_at IS NULL AND generation=${generation}
      RETURNING ${fields(sql)}`;
      if (!claim) {
        return yield* conflict();
      }
      return claim;
    })
  );
});

// Accept only the exact trusted edge hostname. The returned binding identifies
// presentation, never membership. Callback consumers must recheck the claim ID.
export const resolveDomainPage = Effect.fn("BrandDomain.page")(function* (
  value: string,
  policy: DomainRegistry,
  workspaceId?: string
) {
  const hostname = brandHostname(value, policy);
  const hostnameId = hostname && policy.hostnameIds.get(hostname);
  if (!hostnameId) {
    return null;
  }
  const sql = yield* SqlClient.SqlClient;
  const [binding] = yield* sql<BrandPresentationRow & { claimId: string }>`
    SELECT b.id,b.public_slug,b.revision,c.id AS claim_id,b.display_name,b.accent_color,b.logo_url,
      b.dark_logo_url,b.support_url,b.privacy_url,b.terms_url
    FROM brand_domain_claims c JOIN brands b ON b.id=c.brand_id
    WHERE c.hostname=${hostname} AND c.routing_target=${policy.target} AND c.zone_id=${policy.zoneId} AND c.provider_id=${hostnameId}
      AND c.verified_until>clock_timestamp() AND c.revoked_at IS NULL AND b.published
      ${workspaceId === undefined ? sql`` : sql`AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=${workspaceId} AND w.deleted_at IS NULL AND w.agency_id=b.agency_id)`}`;
  return binding
    ? { claimId: binding.claimId, brand: toBrandPresentation(binding) }
    : null;
});

export const resolveDomain = Effect.fn("BrandDomain.resolve")(function* (
  value: string,
  policy: DomainRegistry
) {
  const page = yield* resolveDomainPage(value, policy);
  if (!page) {
    return null;
  }
  const { brand, claimId } = page;
  return {
    brandId: brand.id,
    claimId,
    publicSlug: brand.publicSlug,
    revision: brand.revision,
  };
});
