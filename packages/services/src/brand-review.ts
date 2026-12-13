import { reviewAliasPattern } from "@delulu/core/domain/brand";
import { Context, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { resolveDomainPage } from "./brand-domains";
import {
  domainSnapshot,
  type WorkspaceDomainSettings,
  workspaceDomain,
} from "./brand-registry";
import { bytesToHex, hmacSha256, timingSafeEqual } from "./crypto";

export const ShareReviewConfig =
  Context.Reference<WorkspaceDomainSettings | null>(
    "@delulu/services/ShareReviewConfig",
    { defaultValue: () => null }
  );

export function brandReviews(
  sql: SqlClient.SqlClient,
  settings: WorkspaceDomainSettings | null
) {
  const current = Effect.fnUntraced(function* (workspaceId: string) {
    if (!settings) {
      return;
    }
    const route = yield* workspaceDomain(settings, workspaceId);
    if (!route) {
      return;
    }
    const { host, registry } = route;
    const page = yield* resolveDomainPage(host, registry, workspaceId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql)
    );
    if (!page) {
      return;
    }
    const snapshot = yield* Effect.promise(() =>
      domainSnapshot(registry, host, page.claimId, page.brand)
    );
    return { host, snapshot, brand: page.brand };
  }, Effect.orDie);

  // Only the API has the original high-entropy token. The customer host receives
  // an alias that cannot be used after the brand or its domain binding changes.
  const sign = Effect.fnUntraced(function* (
    snapshot: string,
    workspaceId: string,
    id: string,
    token: string
  ) {
    const signature = yield* Effect.promise(() =>
      hmacSha256(
        token,
        JSON.stringify(["review-v1", snapshot, workspaceId, id])
      )
    );
    return "r1." + snapshot + "." + id + "." + bytesToHex(signature);
  });
  const url = Effect.fnUntraced(function* (
    workspaceId: string,
    id: string,
    token: string
  ) {
    const route = yield* current(workspaceId);
    if (!route) {
      return;
    }
    return (
      "https://" +
      route.host +
      "/review/" +
      (yield* sign(route.snapshot, workspaceId, id, token))
    );
  });
  const valid = Effect.fnUntraced(function* (
    alias: string,
    workspaceId: string,
    token: string,
    brandId: string,
    revision: number
  ) {
    const parts = reviewAliasPattern.exec(alias);
    if (!parts) {
      return false;
    }
    const route = yield* current(workspaceId);
    if (
      !route ||
      route.brand.id !== brandId ||
      route.brand.revision !== revision ||
      route.snapshot !== parts[1]
    ) {
      return false;
    }
    return timingSafeEqual(
      alias,
      yield* sign(route.snapshot, workspaceId, parts[2]!, token)
    );
  });
  return { url, valid };
}
