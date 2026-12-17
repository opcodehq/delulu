import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@delulu/contracts";
import { type AuthContext, MemberId, makeId, WorkspaceId } from "@delulu/core";
import {
  type AgencyCustomerAccessView,
  AgencyCustomerCreate,
  AgencyCustomerInvitationAccept,
  AgencyCustomerInvitationCreate,
  type AgencyCustomerInvitationCreated,
  type AgencyCustomerInvitationView,
  type AgencyCustomerView,
  CustomerSelection,
} from "@delulu/core/domain/agency-customer";
import { getPlanLimits } from "@delulu/payments/plans";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { requireAccountNotPurging } from "./billing-operation";
import {
  defaultEmailBrand,
  type EmailBrand,
  renderBrandEmail,
} from "./brand-email";
import { AuthConfig } from "./config";
import { requireFirstPartySession } from "./first-party-session";
import { MessagingService } from "./messaging";
import { VerifiedRecipientService } from "./verified-recipient";
import { accountSubscriptionActive } from "./workspace-billing";

type AgencyCustomerError =
  | ConflictError
  | ForbiddenError
  | NotFoundError
  | ValidationError;
type Selection = typeof CustomerSelection.Type;
type InvitationRow = Omit<
  AgencyCustomerInvitationView,
  "expiresAt" | "revokedAt" | "acceptedAt"
> & {
  readonly agencyId: string;
  readonly createdByUserId: string;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly acceptedAt: Date | null;
  readonly acceptedByUserId: string | null;
};
const publicInvitation = (
  row: InvitationRow
): AgencyCustomerInvitationView => ({
  id: row.id,
  email: row.email,
  role: row.role,
  scope: row.scope,
  workspaceIds: row.workspaceIds,
  expiresAt: row.expiresAt.toISOString(),
  revokedAt: row.revokedAt?.toISOString() ?? null,
  acceptedAt: row.acceptedAt?.toISOString() ?? null,
});
const decode = <S extends Schema.Decoder<unknown, never>>(
  schema: S,
  input: unknown
) =>
  Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError(
      () =>
        new ValidationError({
          message: "Invalid customer settings",
          issues: [
            {
              path: "settings",
              message: "Check the customer, role and selection fields",
            },
          ],
        })
    )
  );
const hashToken = (token: string) =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(token)
    );
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
  });

export class AgencyCustomerService extends Context.Service<
  AgencyCustomerService,
  {
    readonly list: (
      auth: AuthContext,
      agencyId: string
    ) => Effect.Effect<
      {
        readonly data: readonly AgencyCustomerView[];
        readonly billingStatus: "active" | "unfunded";
      },
      AgencyCustomerError
    >;
    readonly create: (
      auth: AuthContext,
      agencyId: string,
      input: typeof AgencyCustomerCreate.Type
    ) => Effect.Effect<AgencyCustomerView, AgencyCustomerError>;
    readonly access: (
      auth: AuthContext,
      agencyId: string
    ) => Effect.Effect<
      { readonly data: readonly AgencyCustomerAccessView[] },
      AgencyCustomerError
    >;
    readonly updateAccess: (
      auth: AuthContext,
      agencyId: string,
      accessId: string,
      input: Selection
    ) => Effect.Effect<{ readonly updated: true }, AgencyCustomerError>;
    readonly revokeAccess: (
      auth: AuthContext,
      agencyId: string,
      accessId: string
    ) => Effect.Effect<{ readonly revoked: true }, AgencyCustomerError>;
    readonly invitations: (
      auth: AuthContext,
      agencyId: string
    ) => Effect.Effect<
      { readonly data: readonly AgencyCustomerInvitationView[] },
      AgencyCustomerError
    >;
    readonly invite: (
      auth: AuthContext,
      agencyId: string,
      input: typeof AgencyCustomerInvitationCreate.Type
    ) => Effect.Effect<AgencyCustomerInvitationCreated, AgencyCustomerError>;
    readonly revokeInvitation: (
      auth: AuthContext,
      agencyId: string,
      invitationId: string
    ) => Effect.Effect<{ readonly revoked: true }, AgencyCustomerError>;
    readonly accept: (
      auth: AuthContext,
      token: string
    ) => Effect.Effect<
      { readonly agencyId: string; readonly accessId: string },
      AgencyCustomerError
    >;
  }
>()("@delulu/services/AgencyCustomerService") {
  static readonly layer = Layer.effect(
    AgencyCustomerService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const recipients = yield* VerifiedRecipientService;
      const messaging = yield* MessagingService;
      const config = yield* AuthConfig;
      const transaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        sql
          .withTransaction(effect)
          .pipe(Effect.catchTag("SqlError", Effect.die));
      // Mutations lock account, agency, then invite/grant. Read-only settings
      // never take an exclusive account lock.
      const administer = Effect.fn("AgencyCustomerService.administer")(
        function* (auth: AuthContext, agencyId: string, mutation = true) {
          yield* requireFirstPartySession(auth);
          if (mutation) {
            yield* sql`SELECT id FROM billing_accounts WHERE agency_id = ${agencyId} AND kind = 'agency' FOR UPDATE`.pipe(
              Effect.orDie
            );
          }
          const rows = yield* sql<{
            id: string;
            billingAccountId: string;
          }>`SELECT a.id, b.id AS billing_account_id FROM agencies a JOIN agency_members m ON m.agency_id = a.id JOIN billing_accounts b ON b.agency_id = a.id AND b.kind = 'agency'
        WHERE a.id = ${agencyId} AND m.user_id = ${auth.userId} AND m.role IN ('owner', 'admin') ${mutation ? sql`FOR UPDATE OF a` : sql``}`.pipe(
            Effect.orDie
          );
          if (!rows[0]) {
            return yield* new ForbiddenError({
              message:
                "Agency administration is required to manage customers and invitations",
            });
          }
          return rows[0].billingAccountId;
        }
      );
      const selection = Effect.fn("AgencyCustomerService.selection")(function* (
        agencyId: string,
        input: Selection
      ) {
        const valid = yield* decode(CustomerSelection, input);
        const ids = [...new Set(valid.workspaceIds)];
        if (
          (valid.scope === "all" && ids.length > 0) ||
          (valid.scope === "selected" && ids.length === 0)
        ) {
          return yield* new ValidationError({
            message: "Choose all customers or at least one selected customer",
            issues: [
              {
                path: "workspaceIds",
                message: "Selection does not match the requested scope",
              },
            ],
          });
        }
        if (ids.length > 0) {
          const rows = yield* sql<{
            id: string;
          }>`SELECT id FROM workspaces WHERE agency_id = ${agencyId} AND deleted_at IS NULL AND id IN ${sql.in(ids)}`.pipe(
            Effect.orDie
          );
          if (rows.length !== ids.length) {
            return yield* new ForbiddenError({
              message: "Every selected customer must belong to this agency",
            });
          }
        }
        return { ...valid, workspaceIds: ids };
      });
      const materialize = Effect.fn("AgencyCustomerService.materialize")(
        function* (accessId: string) {
          yield* sql`INSERT INTO workspace_members (id, workspace_id, user_id, role, agency_managed)
        SELECT 'member_' || substr(translate(encode(decode(replace(gen_random_uuid()::text, '-', ''), 'hex'), 'base64'), '+/', '-_'), 1, 12), w.id, a.user_id, a.role, true
        FROM agency_customer_access a JOIN workspaces w ON w.agency_id = a.agency_id AND w.deleted_at IS NULL
        WHERE a.id = ${accessId} AND a.revoked_at IS NULL
          AND (a.scope = 'all' OR EXISTS (SELECT 1 FROM agency_customer_access_workspaces s WHERE s.access_id = a.id AND s.workspace_id = w.id))
        ON CONFLICT (workspace_id, user_id) DO NOTHING`.pipe(Effect.orDie);
        }
      );
      const revokeOrphanedKeys = Effect.fn(
        "AgencyCustomerService.revokeOrphanedKeys"
      )(function* (agencyId: string) {
        yield* sql`UPDATE api_keys k SET revoked_at = now() FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
        WHERE k.created_by_member_id = m.id AND w.agency_id = ${agencyId} AND m.agency_managed AND k.revoked_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM live_workspace_members live WHERE live.id = m.id)`.pipe(
          Effect.orDie
        );
      });
      const list = Effect.fn("AgencyCustomerService.list")(function* (
        auth: AuthContext,
        agencyId: string
      ) {
        return yield* transaction(
          Effect.gen(function* () {
            const accountId = yield* administer(auth, agencyId, false);
            const data =
              yield* sql<AgencyCustomerView>`SELECT id, agency_id, name, billing_account_id, 'unfunded' AS billing_status
          FROM workspaces WHERE agency_id = ${agencyId} AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1000`.pipe(
                Effect.orDie
              );
            const active = yield* accountSubscriptionActive(accountId).pipe(
              Effect.provideService(SqlClient.SqlClient, sql)
            );
            const billingStatus = active
              ? ("active" as const)
              : ("unfunded" as const);
            return {
              data: data.map((item) => ({ ...item, billingStatus })),
              billingStatus,
            };
          })
        );
      });
      const create = Effect.fn("AgencyCustomerService.create")(function* (
        auth: AuthContext,
        agencyId: string,
        input: typeof AgencyCustomerCreate.Type
      ) {
        const valid = yield* decode(AgencyCustomerCreate, input);
        return yield* transaction(
          Effect.gen(function* () {
            yield* administer(auth, agencyId);
            const existing = yield* sql<
              AgencyCustomerView & {
                deletedAt: Date | null;
                creatorAccess: boolean;
              }
            >`SELECT w.id, w.agency_id, w.name, w.billing_account_id, w.deleted_at,
          'unfunded' AS billing_status, w.agency_creator_access_requested AS creator_access
          FROM workspaces w WHERE w.agency_id = ${agencyId} AND w.agency_creation_key = ${valid.idempotencyKey}`.pipe(
              Effect.orDie
            );
            if (existing[0]) {
              if (
                existing[0].name !== valid.name.trim() ||
                existing[0].deletedAt !== null ||
                existing[0].creatorAccess !== valid.grantCreatorAccess
              ) {
                return yield* new ConflictError({
                  resource: "customer",
                  message:
                    "This creation request was already used with different settings",
                });
              }
              const {
                deletedAt: _deletedAt,
                creatorAccess: _creatorAccess,
                ...view
              } = existing[0];
              const active = yield* accountSubscriptionActive(
                view.billingAccountId
              ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
              return {
                ...view,
                billingStatus: active
                  ? ("active" as const)
                  : ("unfunded" as const),
              };
            }
            const accounts = yield* sql<{
              id: string;
            }>`SELECT id FROM billing_accounts WHERE agency_id = ${agencyId} AND kind = 'agency'`.pipe(
              Effect.orDie
            );
            if (!accounts[0]) {
              return yield* new ConflictError({
                resource: "billing_account",
                message: "Agency billing account is unavailable",
              });
            }
            const count = yield* sql<{
              count: string;
            }>`SELECT count(*)::text AS count FROM workspaces WHERE agency_id = ${agencyId} AND deleted_at IS NULL`.pipe(
              Effect.orDie
            );
            yield* requireAccountNotPurging(sql, accounts[0].id);
            const limit = getPlanLimits("VIBE").organizations;
            if (limit !== -1 && Number(count[0]?.count ?? 0) >= limit) {
              return yield* new ConflictError({
                resource: "customer_capacity",
                message: `The supported agency team plan allows ${limit} customer workspaces`,
              });
            }
            const id = makeId(WorkspaceId);
            yield* sql`INSERT INTO workspaces (id, name, billing_owner_user_id, billing_account_id, agency_id, agency_creation_key, agency_creator_access_requested, is_personal)
          VALUES (${id}, ${valid.name.trim()}, NULL, ${accounts[0].id}, ${agencyId}, ${valid.idempotencyKey}, ${valid.grantCreatorAccess}, false)`.pipe(
              Effect.orDie
            );
            if (valid.grantCreatorAccess) {
              const accessId = makeId(MemberId);
              yield* sql`INSERT INTO agency_customer_access (id, agency_id, user_id, role, scope, created_by_user_id)
            VALUES (${accessId}, ${agencyId}, ${auth.userId}, 'admin', 'selected', ${auth.userId})`.pipe(
                Effect.orDie
              );
              yield* sql`INSERT INTO agency_customer_access_workspaces (access_id, agency_id, workspace_id) VALUES (${accessId}, ${agencyId}, ${id})`.pipe(
                Effect.orDie
              );
              yield* materialize(accessId);
            }
            yield* sql`INSERT INTO workspace_members (id, workspace_id, user_id, role, agency_managed)
          SELECT 'member_' || substr(translate(encode(decode(replace(gen_random_uuid()::text, '-', ''), 'hex'), 'base64'), '+/', '-_'), 1, 12), ${id}, a.user_id, a.role, true
          FROM agency_customer_access a WHERE a.agency_id = ${agencyId} AND a.scope = 'all' AND a.revoked_at IS NULL
          ON CONFLICT (workspace_id, user_id) DO NOTHING`.pipe(Effect.orDie);
            return {
              id,
              agencyId,
              name: valid.name.trim(),
              billingAccountId: accounts[0].id,
              billingStatus: (yield* accountSubscriptionActive(
                accounts[0].id
              ).pipe(Effect.provideService(SqlClient.SqlClient, sql)))
                ? ("active" as const)
                : ("unfunded" as const),
            };
          })
        );
      });
      const access = Effect.fn("AgencyCustomerService.access")(function* (
        auth: AuthContext,
        agencyId: string
      ) {
        return yield* transaction(
          Effect.gen(function* () {
            yield* administer(auth, agencyId, false);
            const rows = yield* sql<
              Omit<AgencyCustomerAccessView, "revokedAt"> & {
                revokedAt: Date | null;
              }
            >`SELECT a.id, a.user_id, COALESCE(u.name, u.email, (SELECT i.email FROM agency_customer_invitations i WHERE i.access_id = a.id LIMIT 1), 'Team member') AS display_name, a.role, a.scope, a.revoked_at,
          ARRAY(SELECT workspace_id FROM agency_customer_access_workspaces s WHERE s.access_id = a.id ORDER BY workspace_id) AS workspace_ids
          FROM agency_customer_access a JOIN users u ON u.id = a.user_id WHERE a.agency_id = ${agencyId} ORDER BY a.created_at, a.id LIMIT 1000`.pipe(
              Effect.orDie
            );
            return {
              data: rows.map((row) => ({
                ...row,
                revokedAt: row.revokedAt?.toISOString() ?? null,
              })),
            };
          })
        );
      });
      const updateAccess = Effect.fn("AgencyCustomerService.updateAccess")(
        function* (
          auth: AuthContext,
          agencyId: string,
          accessId: string,
          input: Selection
        ) {
          return yield* transaction(
            Effect.gen(function* () {
              yield* administer(auth, agencyId);
              const valid = yield* selection(agencyId, input);
              const rows = yield* sql<{
                id: string;
              }>`UPDATE agency_customer_access SET role = ${valid.role}::workspace_role, scope = ${valid.scope}
          WHERE id = ${accessId} AND agency_id = ${agencyId} AND revoked_at IS NULL RETURNING id`.pipe(
                Effect.orDie
              );
              if (!rows[0]) {
                return yield* new NotFoundError({
                  resource: "customer_access",
                  message: "Active customer access grant not found",
                });
              }
              yield* sql`DELETE FROM agency_customer_access_workspaces WHERE access_id = ${accessId}`.pipe(
                Effect.orDie
              );
              for (const workspaceId of valid.workspaceIds) {
                yield* sql`INSERT INTO agency_customer_access_workspaces (access_id, agency_id, workspace_id) VALUES (${accessId}, ${agencyId}, ${workspaceId})`.pipe(
                  Effect.orDie
                );
              }
              yield* materialize(accessId);
              yield* revokeOrphanedKeys(agencyId);
              return { updated: true as const };
            })
          );
        }
      );
      const revokeAccess = Effect.fn("AgencyCustomerService.revokeAccess")(
        function* (auth: AuthContext, agencyId: string, accessId: string) {
          return yield* transaction(
            Effect.gen(function* () {
              yield* administer(auth, agencyId);
              const rows = yield* sql<{
                id: string;
              }>`UPDATE agency_customer_access SET revoked_at = COALESCE(revoked_at, now()) WHERE id = ${accessId} AND agency_id = ${agencyId} RETURNING id`.pipe(
                Effect.orDie
              );
              if (!rows[0]) {
                return yield* new NotFoundError({
                  resource: "customer_access",
                  message: "Customer access grant not found",
                });
              }
              yield* revokeOrphanedKeys(agencyId);
              return { revoked: true as const };
            })
          );
        }
      );
      const invitationRows = (agencyId: string) =>
        sql<InvitationRow>`SELECT i.*,
      ARRAY(SELECT workspace_id FROM agency_customer_invitation_workspaces s WHERE s.invitation_id = i.id ORDER BY workspace_id) AS workspace_ids
      FROM agency_customer_invitations i WHERE i.agency_id = ${agencyId} ORDER BY i.created_at DESC LIMIT 1000`.pipe(
          Effect.orDie
        );
      const invitations = Effect.fn("AgencyCustomerService.invitations")(
        function* (auth: AuthContext, agencyId: string) {
          return yield* transaction(
            Effect.gen(function* () {
              yield* administer(auth, agencyId, false);
              return {
                data: (yield* invitationRows(agencyId)).map(publicInvitation),
              };
            })
          );
        }
      );
      const invite = Effect.fn("AgencyCustomerService.invite")(function* (
        auth: AuthContext,
        agencyId: string,
        input: typeof AgencyCustomerInvitationCreate.Type
      ) {
        const valid = yield* decode(AgencyCustomerInvitationCreate, input);
        const token = Array.from(
          crypto.getRandomValues(new Uint8Array(32)),
          (byte) => byte.toString(16).padStart(2, "0")
        ).join("");
        const tokenHash = yield* hashToken(token);
        return yield* transaction(
          Effect.gen(function* () {
            yield* administer(auth, agencyId);
            const selected = yield* selection(agencyId, valid);
            const id = crypto.randomUUID();
            const rows =
              yield* sql<InvitationRow>`INSERT INTO agency_customer_invitations (id, agency_id, email, role, scope, token_hash, created_by_user_id)
          VALUES (${id}, ${agencyId}, ${valid.email.toLowerCase()}, ${selected.role}::workspace_role, ${selected.scope}, ${tokenHash}, ${auth.userId}) RETURNING *`.pipe(
                Effect.orDie
              );
            for (const workspaceId of selected.workspaceIds) {
              yield* sql`INSERT INTO agency_customer_invitation_workspaces (invitation_id, agency_id, workspace_id) VALUES (${id}, ${agencyId}, ${workspaceId})`.pipe(
                Effect.orDie
              );
            }
            const brands =
              yield* sql<EmailBrand>`SELECT display_name, logo_url, support_url, support_email, privacy_url, terms_url FROM brands WHERE agency_id = ${agencyId} AND published = true`.pipe(
                Effect.orDie
              );
            const brand = brands[0] ?? defaultEmailBrand;
            const url = new URL("/agency/invitations", config.appBaseUrl);
            url.searchParams.set("token", token);
            yield* messaging.sendTransactional({
              userId: null,
              email: rows[0]!.email,
              messageType: "agency_customer_invitation",
              ...renderBrandEmail(brand, "Workspace invitation", [
                `You have been invited to access workspaces managed by ${brand.displayName}.`,
                `Accept invitation: ${url.href}`,
                `This invitation expires at ${rows[0]!.expiresAt.toISOString()}.`,
              ]),
              idempotencyKey: `agency-invitation:${id}`,
              audience: { kind: "agency_invitation", invitationId: id },
            });
            return {
              invitation: publicInvitation({
                ...rows[0]!,
                workspaceIds: selected.workspaceIds,
              }),
              token,
            };
          })
        );
      });
      const revokeInvitation = Effect.fn(
        "AgencyCustomerService.revokeInvitation"
      )(function* (auth: AuthContext, agencyId: string, invitationId: string) {
        return yield* transaction(
          Effect.gen(function* () {
            yield* administer(auth, agencyId);
            const rows = yield* sql<{
              acceptedAt: Date | null;
            }>`SELECT accepted_at FROM agency_customer_invitations WHERE id = ${invitationId} AND agency_id = ${agencyId} FOR UPDATE`.pipe(
              Effect.orDie
            );
            if (!rows[0]) {
              return yield* new NotFoundError({
                resource: "invitation",
                message: "Invitation not found",
              });
            }
            if (rows[0].acceptedAt !== null) {
              return yield* new ConflictError({
                resource: "invitation",
                message:
                  "This invitation was accepted. Revoke its access grant to remove membership.",
              });
            }
            yield* sql`UPDATE agency_customer_invitations SET revoked_at = COALESCE(revoked_at, now()) WHERE id = ${invitationId}`.pipe(
              Effect.orDie
            );
            return { revoked: true as const };
          })
        );
      });
      const accept = Effect.fn("AgencyCustomerService.accept")(function* (
        auth: AuthContext,
        token: string
      ) {
        yield* requireFirstPartySession(auth);
        yield* decode(AgencyCustomerInvitationAccept, { token });
        const tokenHash = yield* hashToken(token);
        const initial =
          yield* sql<InvitationRow>`SELECT i.*, ARRAY(SELECT workspace_id FROM agency_customer_invitation_workspaces s WHERE s.invitation_id = i.id ORDER BY workspace_id) AS workspace_ids
        FROM agency_customer_invitations i WHERE i.token_hash = ${tokenHash}`.pipe(
            Effect.orDie
          );
        const candidate = initial[0];
        if (!candidate) {
          return yield* new NotFoundError({
            resource: "invitation",
            message: "Invitation not found",
          });
        }
        const users = yield* sql<{
          externalId: string;
        }>`SELECT external_id FROM users WHERE id = ${auth.userId}`.pipe(
          Effect.orDie
        );
        if (!users[0]) {
          return yield* new ForbiddenError({
            message: "An authenticated recipient is required",
          });
        }
        yield* recipients.requireEmail(users[0].externalId, candidate.email);
        return yield* transaction(
          Effect.gen(function* () {
            yield* sql`SELECT id FROM billing_accounts WHERE agency_id = ${candidate.agencyId} AND kind = 'agency' FOR UPDATE`.pipe(
              Effect.orDie
            );
            yield* sql`SELECT id FROM agencies WHERE id = ${candidate.agencyId} FOR UPDATE`.pipe(
              Effect.orDie
            );
            const rows =
              yield* sql<InvitationRow>`SELECT i.*, ARRAY(SELECT workspace_id FROM agency_customer_invitation_workspaces s WHERE s.invitation_id = i.id ORDER BY workspace_id) AS workspace_ids
          FROM agency_customer_invitations i WHERE i.id = ${candidate.id} FOR UPDATE`.pipe(
                Effect.orDie
              );
            const invitation = rows[0];
            const now = yield* Clock.currentTimeMillis;
            if (
              !invitation ||
              invitation.revokedAt !== null ||
              invitation.acceptedAt !== null ||
              invitation.expiresAt.getTime() <= now
            ) {
              return yield* new ConflictError({
                resource: "invitation",
                message:
                  "This invitation has expired, was revoked or has already been accepted",
              });
            }
            yield* selection(invitation.agencyId, invitation);
            const seats = yield* sql<{
              count: string;
              existing: boolean;
            }>`WITH members AS (
              SELECT user_id FROM agency_customer_access WHERE agency_id = ${invitation.agencyId} AND revoked_at IS NULL
              UNION SELECT user_id FROM agency_members WHERE agency_id = ${invitation.agencyId}
              UNION SELECT user_id FROM billing_account_members WHERE billing_account_id IN (SELECT id FROM billing_accounts WHERE agency_id = ${invitation.agencyId})
              UNION SELECT m.user_id FROM live_workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE w.agency_id = ${invitation.agencyId} AND w.deleted_at IS NULL
            ) SELECT count(*)::text AS count, EXISTS (SELECT 1 FROM members WHERE user_id = ${auth.userId}) AS existing FROM members`.pipe(
              Effect.orDie
            );
            const memberLimit = getPlanLimits("VIBE").teamMembers;
            if (
              !seats[0]?.existing &&
              memberLimit !== -1 &&
              Number(seats[0]?.count ?? 0) >= memberLimit
            ) {
              return yield* new ConflictError({
                resource: "member_capacity",
                message: `The supported agency team plan allows ${memberLimit} members`,
              });
            }
            const accessId = makeId(MemberId);
            yield* sql`INSERT INTO agency_customer_access (id, agency_id, user_id, role, scope, created_by_user_id)
          VALUES (${accessId}, ${invitation.agencyId}, ${auth.userId}, ${invitation.role}::workspace_role, ${invitation.scope}, ${invitation.createdByUserId})`.pipe(
              Effect.orDie
            );
            yield* sql`INSERT INTO agency_customer_access_workspaces (access_id, agency_id, workspace_id)
          SELECT ${accessId}, agency_id, workspace_id FROM agency_customer_invitation_workspaces WHERE invitation_id = ${invitation.id}`.pipe(
              Effect.orDie
            );
            yield* materialize(accessId);
            yield* sql`UPDATE agency_customer_invitations SET accepted_at = now(), accepted_by_user_id = ${auth.userId}, access_id = ${accessId} WHERE id = ${invitation.id}`.pipe(
              Effect.orDie
            );
            return { agencyId: invitation.agencyId, accessId };
          })
        );
      });
      return AgencyCustomerService.of({
        list,
        create,
        access,
        updateAccess,
        revokeAccess,
        invitations,
        invite,
        revokeInvitation,
        accept,
      });
    })
  );
}
