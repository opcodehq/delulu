import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import {
  ConflictErrorResponse,
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ValidationErrorResponse,
} from "./errors";
import { Authentication } from "./middleware";

const uuid = Schema.String.check(Schema.isUUID(4));
const claim = Schema.Struct({
  id: uuid,
  hostname: Schema.NonEmptyString,
  proof: uuid,
  txtName: Schema.NonEmptyString,
  cnameTarget: Schema.NonEmptyString,
  checkedAt: Schema.NullOr(Schema.NonEmptyString),
  checkFailed: Schema.Boolean,
  ownership: Schema.Boolean,
  routing: Schema.Boolean,
  hostnameActive: Schema.Boolean,
  certificateActive: Schema.Boolean,
  verifiedUntil: Schema.NullOr(Schema.NonEmptyString),
  revokedAt: Schema.NullOr(Schema.NonEmptyString),
});
const common = {
  params: { agencyId: Schema.NonEmptyString },
  success: claim,
  error: [
    ConflictErrorResponse,
    ForbiddenErrorResponse,
    NotFoundErrorResponse,
    ValidationErrorResponse,
  ],
};
const byId = { ...common, payload: Schema.Struct({ id: uuid }) };
const domains = HttpApiGroup.make("brandDomains")
  .add(
    HttpApiEndpoint.post("claim", "/claim", {
      ...common,
      payload: Schema.Struct({
        hostname: Schema.NonEmptyString.check(Schema.isMaxLength(245)),
      }),
    }),
    HttpApiEndpoint.post("status", "/status", byId),
    HttpApiEndpoint.post("refresh", "/refresh", byId),
    HttpApiEndpoint.post("revoke", "/revoke", {
      ...common,
      payload: Schema.Struct({
        id: uuid,
        action: Schema.Literal("REVOKE_DOMAIN"),
      }),
    })
  )
  .middleware(Authentication)
  .annotate(HttpApi.PayloadParseOptions, { onExcessProperty: "error" })
  .prefix("/v1/agencies/:agencyId/brand/domains");

// The numbered database migration and trusted ingress are separate release gates.
export const BrandDomainApi = HttpApi.make("brandDomains").add(domains);
