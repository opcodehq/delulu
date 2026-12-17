import {
  blueskySignedState,
  type ConnectionClient,
  type ConnectionError,
  type ConnectionReturnTarget,
  ConnectionStore,
  type ConnectionUpsertInput,
  type ConnectionUpsertResult,
  callbackRedirect,
  connectFacebookPage,
  connectFacebookTarget,
  connectGoogleBusinessLocation,
  connectLinkedInTarget,
  ensureFreshToken,
  type FacebookPageChoice,
  type GoogleBusinessLocation,
  getConnection,
  isConnectionError,
  type LinkedInTarget,
  listStoredFacebookPages,
  listStoredGoogleBusinessLocations,
  listStoredLinkedInTargets,
  networkError,
  type PlatformMediaPage,
  type PublishableSocialType,
  pinterestDestinations,
  resolveBlueskyPost,
  type SignerCredentials,
  type SocialProviderTokens,
  type TikTokCreatorInfo,
  verifyFarcasterSigner,
  withConnectionClient,
  withConnectionReturnTarget,
  withConnectionSuccess,
  youtubeCategories,
} from "@delulu/connections";
import {
  ConflictError,
  type ConnectionView,
  NotFoundError,
  ProviderUnavailableError,
} from "@delulu/contracts";
import {
  type AuthContext,
  ConnectionId,
  makeId,
  TokenCipher,
  type WorkspaceId,
} from "@delulu/core";
import type { BrandPresentation } from "@delulu/core/domain/brand";
import { makePostgresConnectionStore } from "@delulu/db";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { AutomationKvNamespace } from "./automation-kv";
import {
  type BrandReturnSettings,
  brandConnectionReturns,
} from "./brand-connection-return";
import { sha256Hex } from "./crypto";
import { LifecycleService } from "./lifecycle";
import { pendingTransfers } from "./pending-connection-transfer";
import { type ProductQuotaError, QuotaGuard } from "./quota";
import { resolveBillingAccount } from "./workspace-billing";

type ConnectionOutput = typeof ConnectionView.Type;
const BASE64_PADDING = /=+$/;
const brandedRedirect = (location: string) =>
  new Response(null, {
    status: 303,
    headers: {
      location,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });

const connectionPrincipal = (auth: AuthContext): string =>
  auth.apiKeyId ? `k:${auth.apiKeyId}` : `u:${auth.userId}`;

export class ConnectionStateConfig extends Context.Service<
  ConnectionStateConfig,
  { readonly secret: string; readonly brandReturns?: BrandReturnSettings }
>()("@delulu/services/ConnectionStateConfig") {}

export interface VerifiedConnectionState {
  readonly platform?: string;
  readonly brandSnapshot?: string;
  readonly workspaceId: string;
  readonly principal: string;
  readonly nonce: string;
  readonly issuedAt: number;
  readonly client?: ConnectionClient;
  readonly returnTarget?: ConnectionReturnTarget;
  readonly includeAutomations?: boolean;
}

export interface VerifiedConnectionTransfer {
  readonly connectionId: string;
  readonly sourceWorkspaceId: string;
  readonly destinationWorkspaceId: string;
  readonly principal: string;
  readonly nonce: string;
  readonly issuedAt: number;
}

const base64Url = (bytes: Uint8Array): string => {
  let value = "";
  for (const byte of bytes) {
    value += String.fromCharCode(byte);
  }
  return btoa(value)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(BASE64_PADDING, "");
};
const encodeText = (value: string): string =>
  base64Url(new TextEncoder().encode(value));
const decodeText = (value: string): string => {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized.padEnd(
    normalized.length + ((4 - (normalized.length % 4)) % 4),
    "="
  );
  const decoded = atob(padded);
  return new TextDecoder().decode(
    Uint8Array.from(decoded, (character) => character.charCodeAt(0))
  );
};
const ConnectionStatePayload = Schema.Struct({
  version: Schema.Literals([2, 3]),
  brandSnapshot: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
  includeAutomations: Schema.optional(Schema.Boolean),
  workspaceId: Schema.String,
  principal: Schema.String,
  nonce: Schema.String,
  issuedAt: Schema.Number,
  client: Schema.optional(Schema.Literals(["cli", "mcp"])),
  returnTarget: Schema.optional(
    Schema.Literals(["socials", "onboarding-connect"])
  ),
});
const ConnectionTransferPayload = Schema.Struct({
  version: Schema.Literal(1),
  connectionId: Schema.String,
  sourceWorkspaceId: Schema.String,
  destinationWorkspaceId: Schema.String,
  principal: Schema.String,
  nonce: Schema.String,
  issuedAt: Schema.Number,
});
const sign = async (secret: string, value: string): Promise<string> => {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(value)
  );
  return base64Url(new Uint8Array(digest).slice(0, 16));
};
const equal = (left: string, right: string): boolean => {
  if (left.length !== right.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < left.length; index++) {
    // biome-ignore lint/suspicious/noBitwiseOperators: constant-time comparison
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
};

export class ConnectionStateService extends Context.Service<
  ConnectionStateService,
  {
    readonly brandReturns?: BrandReturnSettings;
    readonly mint: (
      workspaceId: string,
      auth: AuthContext,
      client?: ConnectionClient,
      returnTarget?: ConnectionReturnTarget,
      includeAutomations?: boolean,
      platform?: string,
      brandSnapshot?: string
    ) => Effect.Effect<string, ConflictError>;
    readonly verify: (
      state: string
    ) => Effect.Effect<VerifiedConnectionState, ConflictError>;
    readonly mintTransfer: (
      input: Omit<VerifiedConnectionTransfer, "nonce" | "issuedAt">
    ) => Effect.Effect<string, ConflictError>;
    readonly verifyTransfer: (
      token: string
    ) => Effect.Effect<VerifiedConnectionTransfer, ConflictError>;
  }
>()("@delulu/services/ConnectionStateService") {
  static readonly layer = Layer.effect(
    ConnectionStateService,
    Effect.gen(function* () {
      const config = yield* ConnectionStateConfig;
      const mint = (
        workspaceId: string,
        auth: AuthContext,
        client?: ConnectionClient,
        returnTarget?: ConnectionReturnTarget,
        includeAutomations?: boolean,
        platform?: string,
        brandSnapshot?: string
      ) =>
        Effect.tryPromise({
          try: async () => {
            if (!config.secret) {
              throw new Error("missing secret");
            }
            const principal = connectionPrincipal(auth);
            const nonce = base64Url(crypto.getRandomValues(new Uint8Array(16)));
            const issuedAt = Math.floor(Date.now() / 1000);
            const version = brandSnapshot ? 3 : 2;
            const payload = encodeText(
              JSON.stringify({
                version,
                brandSnapshot,
                platform,
                workspaceId,
                principal,
                nonce,
                issuedAt,
                ...(includeAutomations ? { includeAutomations: true } : {}),
                ...(client ? { client } : {}),
                ...(returnTarget ? { returnTarget } : {}),
              })
            );
            const value = `v${version}.${payload}`;
            return `${value}.${await sign(config.secret, value)}`;
          },
          catch: () =>
            new ConflictError({
              message: "Connection state signing is unavailable",
              resource: "connection",
            }),
        });
      const verify = (state: string) =>
        Effect.tryPromise({
          try: async () => {
            const parts = state.split(".");
            if (parts[0] === "v2" || parts[0] === "v3") {
              if (parts.length !== 3) {
                throw new Error("bad state");
              }
              const value = parts.slice(0, 2).join(".");
              const expected = await sign(config.secret, value);
              const signature = parts[2] ?? "";
              if (!equal(signature, expected)) {
                throw new Error("expired or invalid state");
              }
              const payload = Schema.decodeUnknownSync(ConnectionStatePayload)(
                JSON.parse(decodeText(parts[1] ?? ""))
              );
              if (
                parts[0] !== "v" + payload.version ||
                (payload.version === 3
                  ? !(payload.brandSnapshot && payload.platform) ||
                    payload.client ||
                    payload.returnTarget === "onboarding-connect"
                  : payload.brandSnapshot !== undefined)
              ) {
                throw new Error("Invalid connection return");
              }
              if (Math.abs(Date.now() / 1000 - payload.issuedAt) > 600) {
                throw new Error("expired or invalid state");
              }
              return {
                workspaceId: payload.workspaceId,
                platform: payload.platform,
                brandSnapshot: payload.brandSnapshot,
                principal: payload.principal,
                nonce: payload.nonce,
                issuedAt: payload.issuedAt,
                client: payload.client,
                returnTarget: payload.returnTarget,
                includeAutomations: payload.includeAutomations,
              };
            }
            if (!(parts.length === 5 || parts.length === 6)) {
              throw new Error("bad legacy state");
            }
            const [workspaceId, principal, nonce, issued] = parts as [
              string,
              string,
              string,
              string,
            ];
            const client = parts.length === 6 ? parts[4] : undefined;
            const signature = parts.at(-1) ?? "";
            if (client && !(client === "cli" || client === "mcp")) {
              throw new Error("bad client");
            }
            const value = client
              ? `${workspaceId}.${principal}.${nonce}.${issued}.${client}`
              : `${workspaceId}.${principal}.${nonce}.${issued}`;
            const expected = await sign(config.secret, value);
            const issuedAt = Number(issued);
            if (
              !(equal(signature, expected) && Number.isFinite(issuedAt)) ||
              Math.abs(Date.now() / 1000 - issuedAt) > 600
            ) {
              throw new Error("expired or invalid state");
            }
            return {
              workspaceId,
              principal,
              nonce,
              issuedAt,
              client: client as ConnectionClient | undefined,
            };
          },
          catch: () =>
            new ConflictError({
              message: "Connection state is invalid or expired",
              resource: "connection",
            }),
        });
      const mintTransfer = (
        input: Omit<VerifiedConnectionTransfer, "nonce" | "issuedAt">
      ) =>
        Effect.tryPromise({
          try: async () => {
            if (!config.secret) {
              throw new Error("missing secret");
            }
            const payload = encodeText(
              JSON.stringify({
                version: 1,
                ...input,
                nonce: base64Url(crypto.getRandomValues(new Uint8Array(16))),
                issuedAt: Math.floor(Date.now() / 1000),
              })
            );
            const value = `transfer.v1.${payload}`;
            return `${value}.${await sign(config.secret, value)}`;
          },
          catch: () =>
            new ConflictError({
              message: "Connection transfer signing is unavailable",
              resource: "connection",
            }),
        });
      const verifyTransfer = (token: string) =>
        Effect.tryPromise({
          try: async () => {
            const parts = token.split(".");
            if (
              !(
                parts.length === 4 &&
                parts[0] === "transfer" &&
                parts[1] === "v1"
              )
            ) {
              throw new Error("bad transfer token");
            }
            const value = parts.slice(0, 3).join(".");
            const expected = await sign(config.secret, value);
            if (!equal(parts[3] ?? "", expected)) {
              throw new Error("invalid transfer token");
            }
            const payload = Schema.decodeUnknownSync(ConnectionTransferPayload)(
              JSON.parse(decodeText(parts[2] ?? ""))
            );
            if (Math.abs(Date.now() / 1000 - payload.issuedAt) > 600) {
              throw new Error("expired transfer token");
            }
            return payload;
          },
          catch: () =>
            new ConflictError({
              message: "Connection transfer is invalid or expired",
              resource: "connection",
            }),
        });
      return ConnectionStateService.of({
        brandReturns: config.brandReturns,
        mint,
        verify,
        mintTransfer,
        verifyTransfer,
      });
    })
  );
}

const toIso = (value: unknown): string | null =>
  value === null || value === undefined
    ? null
    : new Date(value as Date | string).toISOString();

const toOutput = (row: Record<string, unknown>): ConnectionOutput => {
  // `expires_at` is the short-lived access-token expiry. When a connection can
  // be renewed without the user re-authenticating — an OAuth refresh token, or
  // a self-refreshing long-lived token that records its refresh window in
  // `metadata.refreshTokenExpiresIn` — the real re-auth deadline is when that
  // renewal capability lapses, not when the access token does. Surfacing the
  // effective deadline is what makes YouTube (hourly access token, durable
  // refresh token) read as "no expiry" instead of "expires in an hour", and
  // keeps it visually distinct from LinkedIn (no refresh, genuine ~60d expiry).
  const refreshExpiresMs =
    row.refreshExpiresAt === null || row.refreshExpiresAt === undefined
      ? null
      : Number(row.refreshExpiresAt);
  const refreshable = row.hasRefresh === true || refreshExpiresMs !== null;
  const expiresAt = refreshable
    ? refreshExpiresMs && Number.isFinite(refreshExpiresMs)
      ? new Date(refreshExpiresMs).toISOString()
      : null
    : toIso(row.expiresAt);
  return {
    id: String(row.id),
    platform: String(row.platform),
    profileId: String(row.profileId),
    username: row.username === null ? null : String(row.username),
    displayName: row.displayName === null ? null : String(row.displayName),
    profileImage:
      row.profileImage === null || row.profileImage === undefined
        ? null
        : String(row.profileImage),
    expiresAt,
    ...(typeof row.authorizationId === "string"
      ? { authorizationId: row.authorizationId }
      : {}),
    accountType:
      row.accountType === "member" || row.accountType === "organization"
        ? row.accountType
        : null,
  };
};

interface DestinationSelectionInput {
  readonly state: string;
  readonly selectionId: string;
  readonly targetId: string;
}

interface DestinationChoices<T> {
  readonly targets: readonly T[];
  readonly brand?: BrandPresentation;
  readonly brandReturn?: string;
}
type DestinationSelectionResult = ConnectionUpsertResult & {
  readonly brandReturn?: string;
  readonly name: string;
  readonly profileId: string;
  readonly client?: ConnectionClient;
  readonly returnTarget?: ConnectionReturnTarget;
};

export class ConnectionsService extends Context.Service<
  ConnectionsService,
  {
    readonly list: (
      workspaceId: WorkspaceId,
      limit: number,
      offset: number,
      authorizationId?: string
    ) => Effect.Effect<{
      data: readonly ConnectionOutput[];
      total: number;
      limit: number;
      offset: number;
    }>;
    readonly remove: (
      workspaceId: WorkspaceId,
      id: string
    ) => Effect.Effect<void, NotFoundError | ProductQuotaError>;
    readonly listMedia: (input: {
      readonly workspaceId: WorkspaceId;
      readonly connectionId: string;
      readonly kind: "posts" | "stories";
      readonly limit: number;
      readonly after?: string;
    }) => Effect.Effect<
      PlatformMediaPage,
      NotFoundError | ConflictError | ProviderUnavailableError
    >;
    readonly getBlueskyPost: (input: {
      readonly workspaceId: WorkspaceId;
      readonly connectionId: string;
      readonly link: string;
    }) => Effect.Effect<
      Awaited<ReturnType<typeof resolveBlueskyPost>>,
      NotFoundError | ConflictError | ProviderUnavailableError
    >;
    readonly getPinterestDestinations: (input: {
      readonly workspaceId: WorkspaceId;
      readonly connectionId: string;
      readonly boardId?: string;
      readonly bookmark?: string;
    }) => Effect.Effect<
      Awaited<ReturnType<typeof pinterestDestinations>>,
      NotFoundError | ConflictError | ProviderUnavailableError
    >;
    readonly getYouTubeCategories: (input: {
      readonly workspaceId: WorkspaceId;
      readonly connectionId: string;
      readonly regionCode: string;
    }) => Effect.Effect<
      readonly { id: string; title: string }[],
      NotFoundError | ConflictError | ProviderUnavailableError
    >;
    readonly getTikTokCreatorInfo: (input: {
      readonly workspaceId: WorkspaceId;
      readonly connectionId: string;
    }) => Effect.Effect<
      TikTokCreatorInfo,
      NotFoundError | ConflictError | ProviderUnavailableError
    >;
    readonly mint: (
      workspaceId: WorkspaceId,
      platform: string,
      auth: AuthContext,
      includeInsights?: boolean,
      client?: ConnectionClient,
      returnTarget?: ConnectionReturnTarget,
      includeAutomations?: boolean
    ) => Effect.Effect<
      { url: string; expiresIn: number; authorizationId?: string },
      ConflictError | NotFoundError
    >;
    readonly connectFarcaster: (
      workspaceId: WorkspaceId,
      credentials: SignerCredentials
    ) => Effect.Effect<
      { fid: string },
      ConflictError | ProductQuotaError | ProviderUnavailableError
    >;
    readonly upsertFromOAuth: (
      workspaceId: WorkspaceId,
      input: ConnectionUpsertInput,
      principal?: string
    ) => Effect.Effect<
      ConnectionUpsertResult,
      ConflictError | ProductQuotaError
    >;
    readonly handleCallback: (input: {
      readonly platform: string;
      readonly code: string | null;
      readonly error: string | null;
      readonly errorReason: string | null;
      readonly issuer?: string | null;

      readonly state: string;
    }) => Effect.Effect<
      { response: Response; verified: VerifiedConnectionState },
      ConflictError | NotFoundError | ProductQuotaError
    >;
    readonly confirmTransfer: (input: {
      readonly connectionId: string;
      readonly sourceWorkspaceId: WorkspaceId;
      readonly destinationWorkspaceId: WorkspaceId;
    }) => Effect.Effect<
      void,
      ConflictError | NotFoundError | ProductQuotaError
    >;
    readonly confirmOAuthTransfer: (input: {
      readonly connectionId: string;
      readonly destinationWorkspaceId: WorkspaceId;
      readonly auth: AuthContext;
      readonly transferToken: string;
    }) => Effect.Effect<
      void,
      ConflictError | NotFoundError | ProductQuotaError
    >;
    readonly completeFacebook: (input: {
      readonly state: string;
      readonly code: string;
      readonly pageId: string;
      readonly pageName: string;
    }) => Effect.Effect<
      | { readonly status: "connected" }
      | {
          readonly status: "transfer_required";
          readonly connectionId: string;
          readonly sourceWorkspaceId: string;
          readonly transferToken?: string;
        },
      ConflictError
    >;
    readonly listFacebookPages: (input: {
      state: string;
      selectionId: string;
    }) => Effect.Effect<DestinationChoices<FacebookPageChoice>, ConflictError>;
    readonly completeFacebookPage: (
      input: DestinationSelectionInput
    ) => Effect.Effect<DestinationSelectionResult, ConflictError>;
    readonly listLinkedInTargets: (input: {
      readonly state: string;
      readonly selectionId: string;
    }) => Effect.Effect<DestinationChoices<LinkedInTarget>, ConflictError>;
    readonly completeLinkedIn: (
      input: DestinationSelectionInput
    ) => Effect.Effect<DestinationSelectionResult, ConflictError>;
    readonly listGoogleBusinessLocations: (input: {
      readonly state: string;
      readonly selectionId: string;
    }) => Effect.Effect<
      DestinationChoices<GoogleBusinessLocation>,
      ConflictError
    >;
    readonly completeGoogleBusiness: (
      input: DestinationSelectionInput
    ) => Effect.Effect<DestinationSelectionResult, ConflictError>;
  }
>()("@delulu/services/ConnectionsService") {
  static readonly layer = Layer.effect(
    ConnectionsService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const quota = yield* QuotaGuard;
      const lifecycle = yield* LifecycleService;
      const states = yield* ConnectionStateService;
      const returns = brandConnectionReturns(sql, states.brandReturns);
      // Older signed states have no platform. Remove this allowance after
      // every minting instance has been upgraded for the full ten-minute TTL.
      const verifyFor = Effect.fnUntraced(function* (
        state: string,
        platform: string
      ) {
        const verified = yield* states.verify(state);
        if (
          verified.platform !== undefined &&
          verified.platform !== platform.toUpperCase()
        ) {
          return yield* new ConflictError({
            resource: "connection",
            message: "Connection provider does not match authorization",
          });
        }
        return verified;
      });
      const cipher = yield* TokenCipher;
      const temporaryStore = yield* AutomationKvNamespace;
      const tokenStore = Layer.succeed(
        ConnectionStore,
        yield* makePostgresConnectionStore
      );
      const list = Effect.fn("ConnectionsService.list")(function* (
        workspaceId: WorkspaceId,
        limit: number,
        offset: number,
        attempt?: string
      ) {
        const where =
          attempt === undefined
            ? sql`workspace_id = ${workspaceId}`
            : sql`workspace_id = ${workspaceId} AND metadata->>'authorizationId' = ${attempt}`;
        // Keep the count and page on one snapshot, even past the last row.
        const rows = yield* sql<
          Record<string, unknown>
        >`SELECT page.*, totals.total FROM
          (SELECT count(*)::text AS total FROM active_connections WHERE ${where}) totals
          LEFT JOIN (SELECT id, created_at, platform, profile_id, username, display_name,
            metadata->>'profileImage' AS profile_image, expires_at,
            metadata->>'linkedinTargetType' AS account_type,
            metadata->>'authorizationId' AS authorization_id,
            (refresh_token IS NOT NULL) AS has_refresh,
            metadata->>'refreshTokenExpiresIn' AS refresh_expires_at
          FROM active_connections WHERE ${where} ORDER BY created_at DESC, id
          LIMIT ${limit} OFFSET ${offset}) page ON true
          ORDER BY page.created_at DESC, page.id`.pipe(Effect.orDie);
        return {
          data: rows[0]?.id == null ? [] : rows.map(toOutput),
          total: Number(rows[0]?.total ?? 0),
          limit,
          offset,
        };
      });
      const remove = Effect.fn("ConnectionsService.remove")(function* (
        workspaceId: WorkspaceId,
        id: string
      ) {
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.lock(workspaceId);
              const rows = yield* sql<{
                id: string;
              }>`UPDATE connections SET disconnected_at = COALESCE(disconnected_at, now()),
          access_token = '', refresh_token = NULL, expires_at = NULL
          WHERE id = ${id} AND workspace_id = ${workspaceId} RETURNING id`.pipe(
                Effect.orDie
              );
              if (rows.length === 0) {
                return yield* new NotFoundError({
                  message: "Connection not found",
                  resource: "connection",
                });
              }
              yield* quota.refreshConnections(workspaceId);
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
        yield* lifecycle.syncWorkspace({
          workspaceId,
          event: "social_account_disconnected",
          idempotencyKey: `connection-deleted:${id}`,
        });
      });
      const listMedia = Effect.fn("ConnectionsService.listMedia")(
        function* (input: {
          readonly workspaceId: WorkspaceId;
          readonly connectionId: string;
          readonly kind: "posts" | "stories";
          readonly limit: number;
          readonly after?: string;
        }) {
          const rows = yield* sql<{
            platform: string;
            profileId: string;
            accessToken: string;
            cipherVersion: "v1";
          }>`SELECT platform, profile_id, access_token, cipher_version
            FROM active_connections
            WHERE id = ${input.connectionId}
              AND workspace_id = ${input.workspaceId}`.pipe(
            Effect.mapError(
              () =>
                new ProviderUnavailableError({
                  message: "Unable to load the Instagram connection",
                  provider: "Instagram",
                  retryable: true,
                })
            )
          );
          const row = rows[0];
          if (!row) {
            return yield* new NotFoundError({
              message: "Connection not found",
              resource: "connection",
            });
          }
          if (row.platform !== "INSTAGRAM") {
            return yield* new ConflictError({
              message: "DM automation media is available for Instagram only",
              resource: "connection",
            });
          }
          const connection = getConnection(
            row.platform as PublishableSocialType
          );
          const query =
            input.kind === "stories"
              ? connection.queries?.getStories
              : connection.queries?.getPosts;
          if (!query) {
            return yield* new ConflictError({
              message: "This connection does not support automation media",
              resource: "connection",
            });
          }
          const accessToken = yield* cipher
            .decrypt({
              ciphertext: row.accessToken,
              cipherVersion: row.cipherVersion,
            })
            .pipe(
              Effect.mapError(
                () =>
                  new ProviderUnavailableError({
                    message: "Unable to decrypt the Instagram credential",
                    provider: "Instagram",
                    retryable: false,
                  })
              )
            );
          return (yield* query({
            profileId: row.profileId,
            accessToken,
            limit: input.limit,
            after: input.after,
          }).pipe(
            Effect.mapError(
              (error) =>
                new ProviderUnavailableError({
                  message: error.message,
                  provider: error.provider,
                  retryable: error.retryable,
                })
            )
          )) as PlatformMediaPage;
        }
      );
      const providerFailure = (error: ConnectionError) =>
        new ProviderUnavailableError({
          message: error.message,
          provider: error.provider,
          retryable: error.retryable,
        });
      const requireActivePlatform = Effect.fnUntraced(function* (
        input: { workspaceId: WorkspaceId; connectionId: string },
        platform: "PINTEREST" | "YOUTUBE" | "TIKTOK" | "BLUESKY"
      ) {
        const rows = yield* sql<{
          platform: string;
          profileId: string;
        }>`SELECT platform, profile_id FROM active_connections
          WHERE id = ${input.connectionId}
            AND workspace_id = ${input.workspaceId}`.pipe(Effect.orDie);
        const row = rows[0];
        if (!row) {
          return yield* new NotFoundError({
            message: "Connection not found",
            resource: "connection",
          });
        }
        if (row.platform !== platform) {
          return yield* new ConflictError({
            message: "These options are unavailable for this connection",
            resource: "connection",
          });
        }
        return row;
      });
      const settingsAccess = Effect.fnUntraced(function* (
        input: { workspaceId: WorkspaceId; connectionId: string },
        platform: "PINTEREST" | "YOUTUBE" | "TIKTOK"
      ) {
        const row = yield* requireActivePlatform(input, platform);
        const accessToken = yield* ensureFreshToken(input.connectionId).pipe(
          Effect.provide(tokenStore),
          Effect.mapError(providerFailure)
        );
        return { accessToken, profileId: row.profileId };
      });
      const getBlueskyPost = Effect.fn("ConnectionsService.getBlueskyPost")(
        function* (input: {
          workspaceId: WorkspaceId;
          connectionId: string;
          link: string;
        }) {
          yield* requireActivePlatform(input, "BLUESKY");
          return yield* Effect.tryPromise({
            try: () => resolveBlueskyPost(input.link),
            catch: (error) =>
              providerFailure(
                isConnectionError(error)
                  ? error
                  : networkError("Bluesky", "post lookup")
              ),
          });
        }
      );
      const getPinterestDestinations = Effect.fn(
        "ConnectionsService.getPinterestDestinations"
      )(function* (input: {
        workspaceId: WorkspaceId;
        connectionId: string;
        boardId?: string;
        bookmark?: string;
      }) {
        const { accessToken } = yield* settingsAccess(input, "PINTEREST");
        return yield* Effect.tryPromise({
          try: () =>
            pinterestDestinations(accessToken, {
              boardId: input.boardId,
              bookmark: input.bookmark,
            }),
          catch: (error) =>
            providerFailure(
              isConnectionError(error)
                ? error
                : networkError("Pinterest", "destination lookup")
            ),
        });
      });
      const getYouTubeCategories = Effect.fn(
        "ConnectionsService.getYouTubeCategories"
      )(function* (input: {
        workspaceId: WorkspaceId;
        connectionId: string;
        regionCode: string;
      }) {
        const { accessToken } = yield* settingsAccess(input, "YOUTUBE");
        return yield* Effect.tryPromise({
          try: () => youtubeCategories(accessToken, input.regionCode),
          catch: (error) =>
            providerFailure(
              isConnectionError(error)
                ? error
                : networkError("YouTube", "category lookup")
            ),
        });
      });
      const getTikTokCreatorInfo = Effect.fn(
        "ConnectionsService.getTikTokCreatorInfo"
      )(function* (input: {
        readonly workspaceId: WorkspaceId;
        readonly connectionId: string;
      }) {
        const credentials = yield* settingsAccess(input, "TIKTOK");
        const query = getConnection("TIKTOK").queries?.getCreatorInfo;
        if (!query) {
          return yield* new ConflictError({
            message: "TikTok creator settings are unavailable",
            resource: "connection",
          });
        }
        return (yield* query(credentials).pipe(
          Effect.mapError(providerFailure)
        )) as TikTokCreatorInfo;
      });
      // Match the signed CLI attempt without returning the state or its signature in account listings.
      const authorizationId = (
        client: ConnectionClient | undefined,
        state: string
      ) =>
        client === "cli"
          ? Effect.promise(() => sha256Hex(state))
          : Effect.succeed(undefined);
      const withAttempt = (
        value: ConnectionUpsertInput,
        attempt: string | undefined
      ): ConnectionUpsertInput =>
        attempt
          ? {
              ...value,
              metadata: { ...value.metadata, authorizationId: attempt },
            }
          : value;
      const mint = Effect.fn("ConnectionsService.mint")(function* (
        workspaceId: WorkspaceId,
        platform: string,
        auth: AuthContext,
        includeInsights?: boolean,
        client?: ConnectionClient,
        returnTarget?: ConnectionReturnTarget,
        includeAutomations?: boolean
      ) {
        let connection: ReturnType<typeof getConnection>;
        try {
          connection = getConnection(
            platform.toUpperCase() as Parameters<typeof getConnection>[0]
          );
        } catch {
          return yield* new NotFoundError({
            message: "Platform not found",
            resource: "platform",
          });
        }
        const automations =
          platform.toUpperCase() === "INSTAGRAM" && includeAutomations === true;
        // Destination pickers keep their central handoff until selection completes.
        const route =
          states.brandReturns &&
          !client &&
          returnTarget !== "onboarding-connect" &&
          auth.credential === "session" &&
          auth.scopes === "full" &&
          auth.boundWorkspaceId === undefined
            ? yield* returns.current(workspaceId, auth.userId)
            : undefined;
        const state = yield* states.mint(
          workspaceId,
          auth,
          client,
          returnTarget,
          automations,
          platform.toUpperCase(),
          route?.snapshot
        );
        const url = yield* Effect.tryPromise({
          try: () =>
            Promise.resolve(
              connection.auth.getConnectUrl({
                state,
                includeInsights,
                includeAutomations: automations,
                tokenCipher: cipher,
                temporaryStore,
              })
            ),
          catch: () =>
            new ConflictError({
              message: "Unable to initialize provider authorization",
              resource: "connection",
            }),
        });
        const attempt = yield* authorizationId(client, state);
        return {
          url,
          ...(attempt ? { authorizationId: attempt } : {}),
          expiresIn: 600,
        };
      });
      const pending = pendingTransfers(temporaryStore, cipher);
      const upsertFromOAuth = Effect.fn("ConnectionsService.upsertFromOAuth")(
        function* (
          workspaceId: WorkspaceId,
          input: ConnectionUpsertInput,
          principal?: string,
          subscribeInstagram = false,
          brandState?: VerifiedConnectionState,
          selectionState?: string
        ) {
          const access = yield* cipher.encrypt(input.accessToken).pipe(
            Effect.mapError(
              () =>
                new ConflictError({
                  message: "Unable to encrypt connection token",
                  resource: "connection",
                })
            )
          );
          const refresh = input.refreshToken
            ? yield* cipher.encrypt(input.refreshToken).pipe(
                Effect.mapError(
                  () =>
                    new ConflictError({
                      message: "Unable to encrypt refresh token",
                      resource: "connection",
                    })
                )
              )
            : null;
          const metadata = {
            profileImage: input.profileImage,
            refreshTokenExpiresIn: input.refreshTokenExpiresIn,
            ...input.metadata,
          };
          return yield* sql
            .withTransaction(
              Effect.gen(function* () {
                const account = yield* quota.lock(workspaceId);
                if (brandState) {
                  yield* returns.validate(brandState);
                  if (selectionState) {
                    // The receipt commits with the credentials. Failed writes remain retryable.
                    yield* returns.consume("selection:" + selectionState);
                  }
                }
                if (account.kind === "agency") {
                  yield* quota.requireActive(workspaceId);
                }
                yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["connection", input.socialType, input.profileId])}, 0))`;
                const existing = yield* sql<{
                  id: string;
                  workspaceId: string;
                  disconnectedAt: Date | null;
                  revision: string;
                }>`SELECT id, workspace_id, disconnected_at,xmin::text AS revision FROM connections WHERE platform = ${input.socialType} AND profile_id = ${input.profileId} FOR UPDATE`;
                const row = existing[0];
                if (row) {
                  const sourceWorkspaceId = String(row.workspaceId);
                  if (sourceWorkspaceId !== workspaceId) {
                    const transferToken = principal
                      ? yield* states.mintTransfer({
                          connectionId: String(row.id),
                          sourceWorkspaceId,
                          destinationWorkspaceId: workspaceId,
                          principal,
                        })
                      : undefined;
                    if (transferToken) {
                      const { nonce } =
                        yield* states.verifyTransfer(transferToken);
                      yield* pending.stage({
                        nonce,
                        revision: row.revision,
                        access: access.ciphertext,
                        refresh: refresh?.ciphertext ?? null,
                        expiresIn: input.expiresIn ?? null,
                        username: input.username ?? null,
                        displayName: input.fullName ?? null,
                        metadata: JSON.stringify(metadata),
                        subscribeInstagram,
                      });
                    }
                    return {
                      status: "transfer_required",
                      connectionId: String(row.id),
                      sourceWorkspaceId,
                      ...(transferToken ? { transferToken } : {}),
                    } as const;
                  }
                  if (row.disconnectedAt !== null) {
                    yield* quota.charge({
                      workspaceId,
                      resource: "socialAccounts",
                      idempotencyKey: `connection-activation:${row.id}:${crypto.randomUUID()}`,
                    });
                  }
                  yield* sql`UPDATE connections SET access_token = ${access.ciphertext},
            refresh_token = ${refresh?.ciphertext ?? null}, expires_at = ${input.expiresIn ? new Date(input.expiresIn) : null},
            username = ${input.username ?? null}, display_name = ${input.fullName ?? null},
            metadata = ${JSON.stringify(metadata)}::jsonb,
            disconnected_at = NULL
            WHERE id = ${String(row.id)}`.pipe(Effect.orDie);
                  yield* quota.refreshConnections(workspaceId);
                  yield* lifecycle.syncWorkspace({ workspaceId });
                  return { status: "updated" } as const;
                }
                const connectionId = makeId(ConnectionId);
                yield* quota.charge({
                  workspaceId,
                  resource: "socialAccounts",
                  idempotencyKey: `connection:${connectionId}`,
                });
                yield* sql`INSERT INTO connections
          (id, workspace_id, platform, profile_id, username, display_name, access_token, refresh_token,
           cipher_version, expires_at, metadata)
          VALUES (${connectionId}, ${workspaceId}, ${input.socialType}, ${input.profileId},
            ${input.username ?? null}, ${input.fullName ?? null}, ${access.ciphertext}, ${refresh?.ciphertext ?? null},
            'v1', ${input.expiresIn ? new Date(input.expiresIn) : null}, ${JSON.stringify(metadata)}::jsonb)`.pipe(
                  Effect.orDie
                );
                yield* quota.refreshConnections(workspaceId);
                yield* lifecycle.syncWorkspace({
                  workspaceId,
                  event:
                    input.socialType.toLowerCase() === "instagram"
                      ? "instagram_connected"
                      : "social_account_connected",
                  idempotencyKey: `connection-created:${input.socialType}:${input.profileId}`,
                });
                return { status: "created" } as const;
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
        }
      );
      const connectFarcaster = Effect.fn("ConnectionsService.connectFarcaster")(
        function* (workspaceId: WorkspaceId, credentials: SignerCredentials) {
          const fid = yield* Effect.tryPromise({
            try: () => verifyFarcasterSigner(credentials),
            catch: () =>
              new ProviderUnavailableError({
                provider: "Farcaster",
                message: "Could not verify the Farcaster signer",
                retryable: true,
              }),
          });
          if (!fid) {
            return yield* new ConflictError({
              message: "An approved Farcaster signer is required",
              resource: "connection",
            });
          }
          const result = yield* upsertFromOAuth(workspaceId, {
            socialType: "FARCASTER",
            profileId: fid,
            fullName: "Farcaster #" + fid,
            accessToken: JSON.stringify({
              apiKey: credentials.apiKey,
              signerUuid: credentials.signerUuid,
            }),
          });
          if (result.status === "transfer_required") {
            return yield* new ConflictError({
              message: "This Farcaster account belongs to another workspace",
              resource: "connection",
            });
          }
          return { fid };
        }
      );
      const handleCallback = Effect.fn("ConnectionsService.handleCallback")(
        function* (input: {
          readonly platform: string;
          readonly code: string | null;
          readonly error: string | null;
          readonly errorReason: string | null;
          readonly issuer?: string | null;

          readonly state: string;
        }) {
          const signedState =
            input.platform.toLowerCase() === "bluesky"
              ? yield* Effect.tryPromise({
                  try: () =>
                    blueskySignedState(
                      { temporaryStore, tokenCipher: cipher },
                      input.state
                    ),
                  catch: () =>
                    new ConflictError({
                      resource: "connection",
                      message: "Invalid Bluesky state",
                    }),
                })
              : input.state;
          const verified = yield* verifyFor(signedState, input.platform);
          if (verified.brandSnapshot) {
            yield* returns.consume(signedState);
            // Never exchange a code if the provider also reported an error.
            if (input.error !== null || input.errorReason !== null) {
              const destination = yield* returns.validate(
                verified,
                "connection-help"
              );
              return {
                verified,
                response: brandedRedirect(destination.brandReturn),
              };
            }
            yield* returns.validate(verified);
          }

          let connection: ReturnType<typeof getConnection>;
          try {
            connection = getConnection(
              input.platform.toUpperCase() as Parameters<
                typeof getConnection
              >[0]
            );
          } catch {
            return yield* new NotFoundError({
              message: "Platform not found",
              resource: "platform",
            });
          }
          const attempt = yield* authorizationId(verified.client, signedState);
          const outcome = yield* Effect.tryPromise({
            try: async () => {
              let connected:
                | {
                    readonly provider: string;
                    readonly profileId: string;
                    readonly username: string;
                  }
                | undefined;
              let response: Response;
              try {
                response = await connection.auth.handleCallback({
                  tokenCipher: cipher,
                  issuer: input.issuer,
                  code: input.code,
                  error: input.error,
                  errorReason: input.errorReason,
                  state: input.state,
                  userId: verified.principal,
                  includeAutomations: verified.includeAutomations,
                  temporaryStore,
                  upsert: async (value) => {
                    const status = await Effect.runPromise(
                      upsertFromOAuth(
                        verified.workspaceId as WorkspaceId,
                        withAttempt(value, attempt),
                        verified.principal,
                        value.socialType === "INSTAGRAM" &&
                          verified.includeAutomations === true,
                        verified.brandSnapshot ? verified : undefined
                      )
                    );
                    if (status.status !== "transfer_required") {
                      connected = {
                        provider: value.socialType,
                        profileId: value.profileId,
                        username:
                          value.username ?? value.fullName ?? value.profileId,
                      };
                    }
                    return status;
                  },
                });
              } catch {
                response = callbackRedirect(
                  `/socials?error=server_error&provider=${encodeURIComponent(
                    input.platform.toLowerCase()
                  )}`
                );
              }
              const clientResponse = withConnectionClient(
                response,
                verified.client
              );
              const completedResponse = connected
                ? withConnectionSuccess(clientResponse, {
                    ...connected,
                    client: verified.client,
                  })
                : clientResponse;
              return {
                success: !!connected,
                verified,
                response: withConnectionReturnTarget(
                  completedResponse,
                  verified.returnTarget
                ),
              };
            },
            catch: () =>
              new ConflictError({
                message: "Connection callback failed",
                resource: "connection",
              }),
          });
          const { response } = outcome;
          if (
            verified.brandSnapshot &&
            outcome.success &&
            response.status === 302
          ) {
            const location = new URL(response.headers.get("location")!);
            if (
              location.pathname === "/socials" &&
              location.searchParams.get("success") === "true" &&
              !location.searchParams.has("error") &&
              !location.searchParams.has("notification")
            ) {
              const destination = yield* returns.validate(verified);
              return {
                verified,
                response: brandedRedirect(destination.brandReturn),
              };
            }
          }
          return { verified, response };
        }
      );
      const confirmTransfer = Effect.fn("ConnectionsService.confirmTransfer")(
        function* (input: {
          readonly nonce?: string;
          readonly connectionId: string;
          readonly sourceWorkspaceId: WorkspaceId;
          readonly destinationWorkspaceId: WorkspaceId;
        }) {
          const source = yield* resolveBillingAccount({
            workspaceId: input.sourceWorkspaceId,
          }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
          const destination = yield* resolveBillingAccount({
            workspaceId: input.destinationWorkspaceId,
          }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
          const subscription = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                const workspaces = [
                  { id: input.sourceWorkspaceId, accountId: source.accountId },
                  {
                    id: input.destinationWorkspaceId,
                    accountId: destination.accountId,
                  },
                ].sort(
                  (left, right) =>
                    left.accountId.localeCompare(right.accountId) ||
                    left.id.localeCompare(right.id)
                );
                for (const workspace of workspaces) {
                  yield* quota.lock(workspace.id);
                }
                const rows = yield* sql<{
                  id: string;
                  workspaceId: string;
                  disconnectedAt: Date | null;
                  accessToken: string;
                  revision: string;
                  platform: string;
                  profileId: string;
                }>`SELECT id,workspace_id,disconnected_at,access_token,platform,profile_id,xmin::text AS revision FROM connections WHERE id=${input.connectionId} FOR UPDATE`;
                const row = rows[0];
                if (
                  row?.workspaceId === input.destinationWorkspaceId &&
                  row.disconnectedAt === null
                ) {
                  return;
                }
                if (!row || row.workspaceId !== input.sourceWorkspaceId) {
                  return yield* new NotFoundError({
                    message: "Source connection not found",
                    resource: "connection",
                  });
                }
                // Row changes since authorization invalidate this pending grant, including disconnects.
                const grant = input.nonce
                  ? yield* pending.read(input.nonce, row.revision)
                  : undefined;
                if (!(grant || row.accessToken)) {
                  return yield* new ConflictError({
                    message:
                      "Connection credentials were cleared. Restart authorization to transfer this account.",
                    resource: "connection",
                  });
                }
                if (
                  source.accountId !== destination.accountId ||
                  row.disconnectedAt !== null
                ) {
                  yield* quota.charge({
                    workspaceId: input.destinationWorkspaceId,
                    resource: "socialAccounts",
                    idempotencyKey: `connection-transfer:${row.id}:${crypto.randomUUID()}`,
                  });
                }
                if (grant) {
                  yield* sql`UPDATE connections SET workspace_id=${input.destinationWorkspaceId},disconnected_at=NULL,
                    access_token=${grant.access},refresh_token=${grant.refresh},cipher_version='v1',
                    expires_at=${grant.expiresIn ? new Date(grant.expiresIn) : null},
                    username=${grant.username}, display_name=${grant.displayName},metadata=${grant.metadata}::jsonb
                    WHERE id=${row.id}`;
                } else {
                  yield* sql`UPDATE connections SET workspace_id=${input.destinationWorkspaceId},disconnected_at=NULL WHERE id=${row.id}`;
                }
                yield* quota.refreshConnections(input.sourceWorkspaceId);
                yield* quota.refreshConnections(input.destinationWorkspaceId);
                if (grant?.subscribeInstagram && row.platform === "INSTAGRAM") {
                  const accessToken = yield* cipher
                    .decrypt({ ciphertext: grant.access, cipherVersion: "v1" })
                    .pipe(
                      Effect.mapError(
                        () =>
                          new ConflictError({
                            message:
                              "Unable to decrypt the pending Instagram grant",
                            resource: "connection",
                          })
                      )
                    );
                  return { profileId: row.profileId, accessToken };
                }
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
          // No provider request while ownership is pending or database locks are held.
          if (subscription) {
            const webhooks = getConnection("INSTAGRAM").webhooks;
            if (webhooks) {
              yield* webhooks
                .subscribe(subscription)
                .pipe(
                  Effect.catch(() =>
                    Effect.logWarning(
                      "Instagram subscription failed after transfer"
                    )
                  )
                );
            }
          }
        }
      );
      const confirmOAuthTransfer = Effect.fn(
        "ConnectionsService.confirmOAuthTransfer"
      )(function* (input: {
        readonly connectionId: string;
        readonly destinationWorkspaceId: WorkspaceId;
        readonly auth: AuthContext;
        readonly transferToken: string;
      }) {
        const verified = yield* states.verifyTransfer(input.transferToken);
        if (
          !(
            verified.connectionId === input.connectionId &&
            verified.destinationWorkspaceId === input.destinationWorkspaceId &&
            verified.principal === connectionPrincipal(input.auth)
          )
        ) {
          return yield* new ConflictError({
            message: "Connection transfer does not match this request",
            resource: "connection",
          });
        }
        yield* confirmTransfer({
          nonce: verified.nonce,
          connectionId: input.connectionId,
          sourceWorkspaceId: verified.sourceWorkspaceId as WorkspaceId,
          destinationWorkspaceId: input.destinationWorkspaceId,
        });
        yield* pending.discard(verified.nonce);
      });
      const completeFacebook = Effect.fn("ConnectionsService.completeFacebook")(
        function* (input: {
          state: string;
          code: string;
          pageId: string;
          pageName: string;
        }) {
          const verified = yield* verifyFor(input.state, "FACEBOOK");
          if (verified.brandSnapshot) {
            return yield* new ConflictError({
              resource: "connection",
              message: "Use the Facebook Page selection",
            });
          }
          return yield* Effect.tryPromise({
            try: () =>
              connectFacebookPage({
                code: input.code,
                pageId: input.pageId,
                pageName: input.pageName,
                externalId: verified.principal,
                temporaryStore,
                upsert: (value) =>
                  Effect.runPromise(
                    upsertFromOAuth(
                      verified.workspaceId as WorkspaceId,
                      value,
                      verified.principal
                    )
                  ),
              }),
            catch: () =>
              new ConflictError({
                message: "Facebook page connection failed",
                resource: "connection",
              }),
          });
        }
      );
      /** Shared second step for grants that can publish to several destinations. */
      const destinationSelection = <Target>(options: {
        readonly platform: PublishableSocialType;
        readonly name: string;
        readonly list: (input: {
          readonly cipher: TokenCipher["Service"];
          readonly userId: string;
          readonly state: string;
          readonly selectionId: string;
          readonly temporaryStore: typeof temporaryStore;
        }) => Promise<readonly Target[]>;
        readonly connect: (
          input: Parameters<typeof connectLinkedInTarget>[0] & { state: string }
        ) => ReturnType<typeof connectLinkedInTarget>;
        readonly expired: string;
        readonly failed: string;
      }) => ({
        list: Effect.fn(`ConnectionsService.list${options.name}`)(
          function* (input: { state: string; selectionId: string }) {
            const verified = yield* verifyFor(input.state, options.platform);
            const route = verified.brandSnapshot
              ? yield* returns.validate(verified)
              : undefined;
            const targets = yield* Effect.tryPromise({
              try: () =>
                options.list({
                  cipher,
                  userId: verified.principal,
                  state: input.state,
                  selectionId: input.selectionId,
                  temporaryStore,
                }),
              catch: () =>
                new ConflictError({
                  message: options.expired,
                  resource: "connection",
                }),
            });
            return { targets, ...route };
          }
        ),
        complete: Effect.fn(`ConnectionsService.complete${options.name}`)(
          function* (input: DestinationSelectionInput) {
            const verified = yield* verifyFor(input.state, options.platform);
            if (verified.brandSnapshot) {
              yield* returns.validate(verified);
            }
            const attempt = yield* authorizationId(
              verified.client,
              input.state
            );
            const result = yield* Effect.tryPromise({
              try: () =>
                options.connect({
                  cipher,
                  userId: verified.principal,
                  state: input.state,
                  selectionId: input.selectionId,
                  targetId: input.targetId,
                  temporaryStore,
                  upsert: (value) =>
                    Effect.runPromise(
                      upsertFromOAuth(
                        verified.workspaceId as WorkspaceId,
                        withAttempt(value, attempt),
                        verified.principal,
                        false,
                        verified.brandSnapshot ? verified : undefined,
                        input.state
                      )
                    ),
                }),
              catch: () =>
                new ConflictError({
                  message: options.failed,
                  resource: "connection",
                }),
            });
            const route =
              verified.brandSnapshot && result.status !== "transfer_required"
                ? yield* returns.validate(verified)
                : undefined;
            return {
              ...result,
              ...(route ? { brandReturn: route.brandReturn } : {}),
              client: verified.client,
              returnTarget: verified.returnTarget,
            };
          }
        ),
      });
      const facebook = destinationSelection({
        name: "FacebookPage",
        platform: "FACEBOOK",
        list: listStoredFacebookPages,
        connect: connectFacebookTarget,
        expired: "Facebook Page selection expired",
        failed: "Facebook Page connection failed",
      });
      const linkedIn = destinationSelection({
        name: "LinkedIn",
        platform: "LINKEDIN",
        list: listStoredLinkedInTargets,
        connect: connectLinkedInTarget,
        expired: "LinkedIn account selection expired",
        failed: "LinkedIn account connection failed",
      });
      const googleBusiness = destinationSelection({
        name: "GoogleBusiness",
        platform: "GOOGLE_BUSINESS",
        list: listStoredGoogleBusinessLocations,
        connect: connectGoogleBusinessLocation,
        expired: "Business Profile location selection expired",
        failed: "Business Profile location connection failed",
      });
      return ConnectionsService.of({
        list,
        listMedia,
        getTikTokCreatorInfo,
        getBlueskyPost,
        getPinterestDestinations,
        getYouTubeCategories,
        remove,
        mint,
        connectFarcaster,
        upsertFromOAuth,
        handleCallback,
        confirmTransfer,
        confirmOAuthTransfer,
        completeFacebook,
        listFacebookPages: facebook.list,
        completeFacebookPage: facebook.complete,
        listLinkedInTargets: linkedIn.list,
        completeLinkedIn: linkedIn.complete,
        listGoogleBusinessLocations: googleBusiness.list,
        completeGoogleBusiness: googleBusiness.complete,
      });
    })
  );
}

export { blueskyMetadata } from "@delulu/connections";
