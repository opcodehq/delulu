import { ForbiddenError, NotFoundError } from "@delulu/contracts";
import type { AuthContext } from "@delulu/core";
import type { BrandPresentation } from "@delulu/core/domain/brand";
import { Context, Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";
import {
  type BrandPresentationRow,
  toBrandPresentation,
} from "./brand-presentation";
import { requireFirstPartySession } from "./first-party-session";
import { MembershipService } from "./membership";

export class BrandService extends Context.Service<
  BrandService,
  {
    readonly public: (
      slug: string
    ) => Effect.Effect<BrandPresentation, NotFoundError>;
    readonly forWorkspace: (
      auth: AuthContext,
      workspaceId: string
    ) => Effect.Effect<BrandPresentation | null, ForbiddenError>;
  }
>()("@delulu/services/BrandService") {
  static readonly layer = Layer.effect(
    BrandService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const membership = yield* MembershipService;
      const publicBrand = Effect.fn("BrandService.public")(function* (
        slug: string
      ) {
        const rows =
          yield* sql<BrandPresentationRow>`SELECT id, public_slug, display_name, accent_color, logo_url, dark_logo_url, support_url, privacy_url, terms_url, revision FROM brands WHERE public_slug = ${slug} AND published = true`.pipe(
            Effect.orDie
          );
        if (!rows[0]) {
          return yield* new NotFoundError({
            resource: "brand",
            message: "Brand page not found",
          });
        }
        return toBrandPresentation(rows[0]);
      });
      const forWorkspace = Effect.fn("BrandService.forWorkspace")(function* (
        auth: AuthContext,
        workspaceId: string
      ) {
        yield* requireFirstPartySession(auth);
        const member = yield* membership.resolve({
          workspaceId,
          userId: auth.userId,
        });
        if (Option.isNone(member)) {
          return yield* new ForbiddenError({
            message: "You are not a member of this workspace",
          });
        }
        const rows = yield* sql<
          BrandPresentationRow & { readonly brandId: string | null }
        >`SELECT b.id AS brand_id, b.id, b.public_slug, b.display_name, b.accent_color, b.logo_url, b.dark_logo_url, b.support_url, b.privacy_url, b.terms_url, b.revision FROM workspaces w LEFT JOIN brands b ON b.agency_id = w.agency_id AND b.published = true WHERE w.id = ${workspaceId} AND w.deleted_at IS NULL`.pipe(
          Effect.orDie
        );
        if (!rows[0]) {
          return yield* new ForbiddenError({
            message: "You are not a member of this workspace",
          });
        }
        return rows[0].brandId ? toBrandPresentation(rows[0]) : null;
      });
      return BrandService.of({ public: publicBrand, forWorkspace });
    })
  ).pipe(Layer.provide(MembershipService.layer));
}
