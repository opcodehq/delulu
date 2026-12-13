import { ConflictError } from "@delulu/contracts";
import { roleScopeCeiling, type WorkspaceRole } from "@delulu/core";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { resolveDomainPage } from "./brand-domains";
import { domainRegistry, domainSnapshot } from "./brand-registry";
import { sha256Hex } from "./crypto";

export interface BrandReturnSettings {
  readonly hosts: string;
  readonly bindings: string;
}

const returnHosts = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.String)
);
const invalid = () =>
  new ConflictError({
    resource: "connection",
    message: "Restart authorization from the workspace",
  });

// The browser cannot select the origin. The signed snapshot pins one claim
// and published brand revision without revealing the host to the provider.
export function brandConnectionReturns(
  sql: SqlClient.SqlClient,
  settings?: BrandReturnSettings
) {
  const current = Effect.fnUntraced(function* (
    workspaceId: string,
    userId: string
  ) {
    if (!settings) {
      return undefined;
    }
    const hosts = yield* Schema.decodeUnknownEffect(returnHosts)(
      settings.hosts
    );
    if (!Object.hasOwn(hosts, workspaceId)) {
      return undefined;
    }
    const host = hosts[workspaceId]!;
    const registry = yield* domainRegistry(settings.bindings);
    const binding = yield* resolveDomainPage(host, registry).pipe(
      Effect.provideService(SqlClient.SqlClient, sql)
    );
    if (!binding) {
      return yield* invalid();
    }
    const [member] = yield* sql<{ role: WorkspaceRole }>`
      SELECT m.role FROM live_workspace_members m
      JOIN workspaces w ON w.id=m.workspace_id
      JOIN brands b ON b.agency_id=w.agency_id
      WHERE w.id=${workspaceId} AND m.user_id=${userId} AND b.id=${binding.brand.id}
        AND b.published AND b.revision=${binding.brand.revision}`;
    if (!(member && roleScopeCeiling[member.role].includes("accounts:write"))) {
      return yield* invalid();
    }
    const snapshot = yield* Effect.promise(() =>
      domainSnapshot(registry, host, binding.claimId, binding.brand)
    );
    return { host, snapshot, brand: binding.brand };
  }, Effect.mapError(invalid));
  const validate = Effect.fnUntraced(function* (state: {
    workspaceId: string;
    principal: string;
    brandSnapshot?: string;
  }) {
    if (!(state.brandSnapshot && state.principal.startsWith("u:"))) {
      return yield* invalid();
    }
    const route = yield* current(state.workspaceId, state.principal.slice(2));
    if (!route || route.snapshot !== state.brandSnapshot) {
      return yield* invalid();
    }
    return {
      brand: route.brand,
      brandReturn: "https://" + route.host + "/connection/" + route.snapshot,
    };
  });
  const consume = Effect.fnUntraced(function* (state: string) {
    const hash = yield* Effect.promise(() => sha256Hex(state));
    const rows =
      yield* sql`INSERT INTO brand_connection_receipts(state_hash,expires_at)
      VALUES (${hash},now()+interval '21 minutes') ON CONFLICT DO NOTHING RETURNING state_hash`;
    if (!rows.length) {
      return yield* invalid();
    }
  }, Effect.mapError(invalid));
  return { current, validate, consume };
}
