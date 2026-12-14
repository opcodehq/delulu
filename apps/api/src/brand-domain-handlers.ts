import { BrandDomainApi } from "@delulu/contracts/brand-domains";
import { CurrentAuth } from "@delulu/core";
import {
  type Claim,
  claimDomain,
  type DomainOperator,
  domainStatus,
  listDomains,
  refreshDomain,
  revokeDomain,
} from "@delulu/services/private-brand-domains";
import { Effect, Layer } from "effect";
import { HttpEffect, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./auth-middleware";

const owner = Effect.fnUntraced(function* (agencyId: string) {
  yield* HttpEffect.appendPreResponseHandler((_, response) =>
    Effect.succeed(
      HttpServerResponse.setHeader(response, "cache-control", "no-store")
    )
  );
  return { auth: yield* CurrentAuth, agencyId };
});
export function brandDomainHandlers(operator: DomainOperator) {
  const view = (agencyId: string, claim: Claim) => ({
    agencyId,
    ...claim,
    txtName: "_delulu." + claim.hostname,
    cnameTarget: operator.target,
    checkedAt: claim.checkedAt?.toISOString() ?? null,
    verifiedUntil: claim.verifiedUntil?.toISOString() ?? null,
    revokedAt: claim.revokedAt?.toISOString() ?? null,
  });
  return HttpApiBuilder.group(BrandDomainApi, "brandDomains", (handlers) =>
    handlers
      .handle(
        "list",
        Effect.fnUntraced(function* ({ params, payload }) {
          const page = yield* listDomains(
            yield* owner(params.agencyId),
            payload.after
          ).pipe(Effect.catchTag("SqlError", Effect.die));
          return {
            ...page,
            items: page.items.map((item) => view(page.agencyId, item)),
          };
        })
      )
      .handle(
        "claim",
        Effect.fnUntraced(function* ({ params, payload }) {
          return view(
            params.agencyId,
            yield* claimDomain(
              yield* owner(params.agencyId),
              payload.hostname,
              operator
            ).pipe(Effect.catchTag("SqlError", Effect.die))
          );
        })
      )
      .handle(
        "status",
        Effect.fnUntraced(function* ({ params, payload }) {
          return view(
            params.agencyId,
            yield* domainStatus(yield* owner(params.agencyId), payload.id).pipe(
              Effect.catchTag("SqlError", Effect.die)
            )
          );
        })
      )
      .handle(
        "refresh",
        Effect.fnUntraced(function* ({ params, payload }) {
          return view(
            params.agencyId,
            yield* refreshDomain(
              yield* owner(params.agencyId),
              payload.id,
              operator
            ).pipe(Effect.catchTag("SqlError", Effect.die))
          );
        })
      )
      .handle(
        "revoke",
        Effect.fnUntraced(function* ({ params, payload }) {
          return view(
            params.agencyId,
            yield* revokeDomain(yield* owner(params.agencyId), payload.id).pipe(
              Effect.catchTag("SqlError", Effect.die)
            )
          );
        })
      )
  ).pipe(Layer.provide(AuthenticationLive));
}
