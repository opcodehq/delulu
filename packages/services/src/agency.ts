import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@delulu/contracts";
import {
  AgencyId,
  AgencyMemberId,
  type AuthContext,
  BrandId,
  makeId,
} from "@delulu/core";
import {
  AgencyCreate,
  type AgencyRole,
  type AgencyView,
  BrandPatch,
  type BrandView,
} from "@delulu/core/domain/agency";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { provisionAgencyBillingAccount } from "./billing-accounts";
import {
  type BrandPresentationRow,
  toBrandPresentation,
} from "./brand-presentation";
import { requireFirstPartySession } from "./first-party-session";

type AgencyError =
  | ForbiddenError
  | ConflictError
  | NotFoundError
  | ValidationError;
type CreateInput = typeof AgencyCreate.Type;
type PatchInput = typeof BrandPatch.Type;
interface BrandRow extends BrandPresentationRow {
  readonly agencyId: string;
  readonly published: boolean;
  readonly updatedAt: Date;
  readonly supportEmail: string | null;
}
const publicBrand = (row: BrandRow): BrandView => ({
  ...toBrandPresentation(row),
  agencyId: row.agencyId,
  published: row.published,
  updatedAt: row.updatedAt.toISOString(),
  supportEmail: row.supportEmail,
});
const decode = <S extends Schema.Decoder<unknown, never>>(
  schema: S,
  input: unknown
) =>
  Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError(
      () =>
        new ValidationError({
          message: "Invalid agency settings",
          issues: [
            {
              path: "settings",
              message:
                "Use a name up to 100 characters, a six-digit hex color, public HTTPS URLs and a valid support email",
            },
          ],
        })
    )
  );

export class AgencyService extends Context.Service<
  AgencyService,
  {
    readonly list: (
      auth: AuthContext
    ) => Effect.Effect<{ readonly data: readonly AgencyView[] }, AgencyError>;
    readonly create: (
      auth: AuthContext,
      input: CreateInput
    ) => Effect.Effect<AgencyView, AgencyError>;
    readonly getBrand: (
      auth: AuthContext,
      agencyId: string
    ) => Effect.Effect<BrandView, AgencyError>;
    readonly patchBrand: (
      auth: AuthContext,
      agencyId: string,
      input: PatchInput
    ) => Effect.Effect<BrandView, AgencyError>;
  }
>()("@delulu/services/AgencyService") {
  static readonly layer = Layer.effect(
    AgencyService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const membership = Effect.fn("AgencyService.membership")(function* (
        auth: AuthContext,
        agencyId: string,
        admin: boolean
      ) {
        yield* requireFirstPartySession(auth);
        const rows = yield* sql<{
          role: AgencyRole;
        }>`SELECT role FROM agency_members WHERE agency_id = ${agencyId} AND user_id = ${auth.userId} FOR SHARE`.pipe(
          Effect.orDie
        );
        if (
          !rows[0] ||
          (admin && rows[0].role !== "owner" && rows[0].role !== "admin")
        ) {
          return yield* new ForbiddenError({
            message: "You do not have permission to manage this agency",
          });
        }
        return rows[0].role;
      });
      const readBrand = Effect.fn("AgencyService.readBrand")(function* (
        agencyId: string
      ) {
        const rows =
          yield* sql<BrandRow>`SELECT * FROM brands WHERE agency_id = ${agencyId}`.pipe(
            Effect.orDie
          );
        if (!rows[0]) {
          return yield* new NotFoundError({
            resource: "brand",
            message: "Brand not found",
          });
        }
        return publicBrand(rows[0]);
      });
      const getBrand = Effect.fn("AgencyService.getBrand")(function* (
        auth: AuthContext,
        agencyId: string
      ) {
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* membership(auth, agencyId, false);
              return yield* readBrand(agencyId);
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      const list = Effect.fn("AgencyService.list")(function* (
        auth: AuthContext
      ) {
        yield* requireFirstPartySession(auth);
        const rows = yield* sql<
          BrandRow & {
            name: string;
            role: AgencyRole;
            brandId: string;
          }
        >`SELECT b.*, a.name, m.role, b.id AS brand_id FROM agencies a JOIN agency_members m ON m.agency_id = a.id JOIN brands b ON b.agency_id = a.id WHERE m.user_id = ${auth.userId} ORDER BY a.created_at, a.id`.pipe(
          Effect.orDie
        );
        return {
          data: rows.map(
            (row): AgencyView => ({
              id: row.agencyId,
              name: row.name,
              role: row.role,
              brand: publicBrand({ ...row, id: row.brandId }),
            })
          ),
        };
      });
      const create = Effect.fn("AgencyService.create")(function* (
        auth: AuthContext,
        input: CreateInput
      ) {
        yield* requireFirstPartySession(auth);
        const valid = yield* decode(AgencyCreate, input);
        const name = valid.name.trim();
        const agencyId = makeId(AgencyId);
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const inserted = yield* sql<{
                id: string;
              }>`INSERT INTO agencies (id, name, created_by_user_id, creation_key) VALUES (${agencyId}, ${name}, ${auth.userId}, ${valid.idempotencyKey ?? null}) ON CONFLICT (created_by_user_id, creation_key) DO NOTHING RETURNING id`.pipe(
                Effect.orDie
              );
              if (!inserted[0]) {
                const existing = yield* sql<{
                  id: string;
                  name: string;
                }>`SELECT id, name FROM agencies WHERE created_by_user_id = ${auth.userId} AND creation_key = ${valid.idempotencyKey ?? null}`.pipe(
                  Effect.orDie
                );
                if (!existing[0] || existing[0].name !== name) {
                  return yield* new ConflictError({
                    resource: "agency",
                    message:
                      "This creation request was already used with different settings",
                  });
                }
                const role = yield* membership(auth, existing[0].id, false);
                return {
                  id: existing[0].id,
                  name: existing[0].name,
                  role,
                  brand: yield* readBrand(existing[0].id),
                };
              }
              yield* sql`INSERT INTO agency_members (id, agency_id, user_id, role) VALUES (${makeId(AgencyMemberId)}, ${agencyId}, ${auth.userId}, 'owner')`.pipe(
                Effect.orDie
              );
              yield* sql`INSERT INTO brands (id, agency_id, display_name) VALUES (${makeId(BrandId)}, ${agencyId}, ${name})`.pipe(
                Effect.orDie
              );
              yield* provisionAgencyBillingAccount(sql, agencyId, auth.userId);
              return {
                id: agencyId,
                name,
                role: "owner" as const,
                brand: yield* readBrand(agencyId),
              };
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      const patchBrand = Effect.fn("AgencyService.patchBrand")(function* (
        auth: AuthContext,
        agencyId: string,
        input: PatchInput
      ) {
        yield* requireFirstPartySession(auth);
        const valid = yield* decode(BrandPatch, input);
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* membership(auth, agencyId, true);
              const changes = {
                displayName: valid.displayName.trim(),
                accentColor: valid.accentColor,
                ...(valid.published === undefined
                  ? {}
                  : { published: valid.published }),
                ...(valid.logoUrl === undefined
                  ? {}
                  : { logoUrl: valid.logoUrl }),
                ...(valid.darkLogoUrl === undefined
                  ? {}
                  : { darkLogoUrl: valid.darkLogoUrl }),
                ...(valid.supportUrl === undefined
                  ? {}
                  : { supportUrl: valid.supportUrl }),
                ...(valid.privacyUrl === undefined
                  ? {}
                  : { privacyUrl: valid.privacyUrl }),
                ...(valid.termsUrl === undefined
                  ? {}
                  : { termsUrl: valid.termsUrl }),
                ...(valid.supportEmail === undefined
                  ? {}
                  : { supportEmail: valid.supportEmail }),
              };
              const rows =
                yield* sql<BrandRow>`UPDATE brands SET ${sql.update(changes)}, revision = revision + 1, updated_at = clock_timestamp() WHERE agency_id = ${agencyId} AND revision = ${valid.expectedRevision} RETURNING *`.pipe(
                  Effect.orDie
                );
              if (!rows[0]) {
                return yield* new ConflictError({
                  resource: "brand",
                  message:
                    "Brand settings changed. Reload the latest settings before saving again.",
                });
              }
              return publicBrand(rows[0]);
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      return AgencyService.of({ list, create, getBrand, patchBrand });
    })
  );
}
