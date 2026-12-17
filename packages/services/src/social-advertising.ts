import {
  type ConnectSocialAdAccountRequest,
  ForbiddenError,
  NotFoundError,
  ProviderUnavailableError,
  type SocialAdProvider,
  type SocialAdReportRequest,
  ValidationError,
} from "@delulu/contracts";
import { type CipherVersion, TokenCipher } from "@delulu/core";
import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  LinkedInAdAccountId,
  linkedinAdsReport,
  listLinkedInCampaigns,
} from "./linkedin-ads";
import {
  listPinterestCampaigns,
  PinterestAdAccountId,
  pinterestAdsReport,
} from "./pinterest-ads";
import {
  listSnapchatCampaigns,
  SnapchatAdUuid,
  snapchatAdsReport,
} from "./snapchat-ads";
import { listTikTokCampaigns, TikTokAdvertiserId } from "./tiktok-ads";
import { tiktokAdsReport } from "./tiktok-ads-reports";
import { listXCampaigns, XAdAccountId, xAdsReport } from "./x-ads";

const uuidSchema = Schema.String.check(Schema.isUUID());

interface SocialAdAccountRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly provider: SocialAdProvider;
  readonly externalAccountId: string;
  readonly accountName: string;
  readonly currency: string;
  readonly timeZone: string;
  readonly encryptedAccessToken: string;
  readonly tokenCipherVersion: CipherVersion;
  readonly tokenExpiresAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function validateExternalAccountId(
  provider: SocialAdProvider,
  externalAccountId: string
) {
  switch (provider) {
    case "tiktok_ads":
      return Schema.is(TikTokAdvertiserId)(externalAccountId);
    case "linkedin_ads":
      return Schema.is(LinkedInAdAccountId)(externalAccountId);
    case "pinterest_ads":
      return Schema.is(PinterestAdAccountId)(externalAccountId);
    case "x_ads":
      return Schema.is(XAdAccountId)(externalAccountId);
    case "snapchat_ads":
      return Schema.is(SnapchatAdUuid)(externalAccountId);
    default:
      return false;
  }
}

function toSummary(row: SocialAdAccountRow) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    provider: row.provider,
    externalAccountId: row.externalAccountId,
    accountName: row.accountName,
    currency: row.currency,
    timeZone: row.timeZone,
    tokenExpiresAt: row.tokenExpiresAt
      ? row.tokenExpiresAt.toISOString()
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapProviderFailure(
  provider: SocialAdProvider,
  error: "denied" | "invalid" | "unavailable" | "incomplete"
) {
  if (error === "denied") {
    return new ForbiddenError({
      message: `${provider} advertising access denied or expired`,
    });
  }
  if (error === "invalid") {
    return new ValidationError({
      message: `Invalid ${provider} advertising request or provider payload`,
      issues: [],
    });
  }
  return new ProviderUnavailableError({
    message:
      error === "incomplete"
        ? `${provider} returned a truncated or capped report`
        : `${provider} advertising API is temporarily unavailable`,
    provider,
    retryable: error === "unavailable",
  });
}

const loadActiveAccount = Effect.fn("SocialAdvertising.loadActiveAccount")(
  function* (workspaceId: string, accountId: string) {
    if (!Schema.is(uuidSchema)(accountId)) {
      return yield* new ValidationError({
        message: "Invalid advertising account ID",
        issues: [{ path: "accountId", message: "Must be a valid UUID" }],
      });
    }
    const sql = yield* SqlClient.SqlClient;
    const cipher = yield* TokenCipher;
    const rows = yield* sql<SocialAdAccountRow>`
      SELECT
        id,
        workspace_id,
        provider,
        external_account_id,
        account_name,
        currency,
        time_zone,
        encrypted_access_token,
        token_cipher_version,
        token_expires_at,
        created_at,
        updated_at
      FROM social_ad_accounts
      WHERE id = ${accountId}::uuid
        AND workspace_id = ${workspaceId}
        AND revoked_at IS NULL
    `.pipe(Effect.orDie);
    const row = rows[0];
    if (!row) {
      return yield* new NotFoundError({
        message: "Social advertising account not found",
        resource: "social_ad_account",
      });
    }
    if (row.tokenExpiresAt && row.tokenExpiresAt.getTime() <= Date.now()) {
      return yield* new ForbiddenError({
        message: `${row.provider} advertising token has expired; reconnect required`,
      });
    }
    const plaintext = yield* cipher
      .decrypt({
        ciphertext: row.encryptedAccessToken,
        cipherVersion: row.tokenCipherVersion,
      })
      .pipe(
        Effect.mapError(
          () =>
            new ProviderUnavailableError({
              message: "Unable to decrypt advertising credentials",
              provider: row.provider,
              retryable: false,
            })
        )
      );
    return { row, token: Redacted.make(plaintext) };
  }
);

export const listSocialAdAccounts = Effect.fn("SocialAdvertising.listAccounts")(
  function* (workspaceId: string) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<SocialAdAccountRow>`
      SELECT
        id,
        workspace_id,
        provider,
        external_account_id,
        account_name,
        currency,
        time_zone,
        encrypted_access_token,
        token_cipher_version,
        token_expires_at,
        created_at,
        updated_at
      FROM social_ad_accounts
      WHERE workspace_id = ${workspaceId}
        AND revoked_at IS NULL
      ORDER BY created_at DESC
    `.pipe(Effect.orDie);
    return { items: rows.map(toSummary) };
  }
);

export const connectSocialAdAccount = Effect.fn(
  "SocialAdvertising.connectAccount"
)(function* (
  workspaceId: string,
  userId: string,
  input: typeof ConnectSocialAdAccountRequest.Type
) {
  if (!validateExternalAccountId(input.provider, input.externalAccountId)) {
    return yield* new ValidationError({
      message: `Invalid external account ID for ${input.provider}`,
      issues: [
        {
          path: "externalAccountId",
          message: `Does not match ${input.provider} account ID format`,
        },
      ],
    });
  }
  let expiresAt: Date | null = null;
  if (input.tokenExpiresAt) {
    const parsed = Date.parse(input.tokenExpiresAt);
    if (!Number.isFinite(parsed) || parsed <= Date.now()) {
      return yield* new ValidationError({
        message: "tokenExpiresAt must be a valid future ISO timestamp",
        issues: [{ path: "tokenExpiresAt", message: "Invalid expiration" }],
      });
    }
    expiresAt = new Date(parsed);
  }
  const sql = yield* SqlClient.SqlClient;
  const cipher = yield* TokenCipher;
  const encrypted = yield* cipher.encrypt(input.accessToken).pipe(
    Effect.mapError(
      () =>
        new ProviderUnavailableError({
          message: "Unable to encrypt advertising credentials",
          provider: input.provider,
          retryable: false,
        })
    )
  );
  const timeZone = input.timeZone ?? "UTC";
  const rows = yield* sql<SocialAdAccountRow>`
    INSERT INTO social_ad_accounts (
      workspace_id,
      provider,
      external_account_id,
      account_name,
      currency,
      time_zone,
      encrypted_access_token,
      token_cipher_version,
      token_expires_at,
      connected_by_user_id,
      revoked_at
    )
    VALUES (
      ${workspaceId},
      ${input.provider},
      ${input.externalAccountId},
      ${input.accountName},
      ${input.currency},
      ${timeZone},
      ${encrypted.ciphertext},
      ${encrypted.cipherVersion},
      ${expiresAt},
      ${userId},
      NULL
    )
    ON CONFLICT (workspace_id, provider, external_account_id)
    DO UPDATE SET
      account_name = EXCLUDED.account_name,
      currency = EXCLUDED.currency,
      time_zone = EXCLUDED.time_zone,
      encrypted_access_token = EXCLUDED.encrypted_access_token,
      token_cipher_version = EXCLUDED.token_cipher_version,
      token_expires_at = EXCLUDED.token_expires_at,
      connected_by_user_id = EXCLUDED.connected_by_user_id,
      revoked_at = NULL,
      updated_at = now()
    RETURNING
      id,
      workspace_id,
      provider,
      external_account_id,
      account_name,
      currency,
      time_zone,
      encrypted_access_token,
      token_cipher_version,
      token_expires_at,
      created_at,
      updated_at
  `.pipe(Effect.orDie);
  return toSummary(rows[0]!);
});

export const disconnectSocialAdAccount = Effect.fn(
  "SocialAdvertising.disconnectAccount"
)(function* (workspaceId: string, accountId: string) {
  if (!Schema.is(uuidSchema)(accountId)) {
    return yield* new ValidationError({
      message: "Invalid advertising account ID",
      issues: [{ path: "accountId", message: "Must be a valid UUID" }],
    });
  }
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ id: string }>`
    UPDATE social_ad_accounts
    SET
      revoked_at = now(),
      encrypted_access_token = '',
      updated_at = now()
    WHERE id = ${accountId}::uuid
      AND workspace_id = ${workspaceId}
      AND revoked_at IS NULL
    RETURNING id
  `.pipe(Effect.orDie);
  if (!rows[0]) {
    return yield* new NotFoundError({
      message: "Social advertising account not found",
      resource: "social_ad_account",
    });
  }
  return { disconnected: true, accountId: rows[0].id };
});

export const listSocialAdCampaigns = Effect.fn(
  "SocialAdvertising.listCampaigns"
)(function* (workspaceId: string, accountId: string, cursor?: string) {
  const { row, token } = yield* loadActiveAccount(workspaceId, accountId);
  switch (row.provider) {
    case "tiktok_ads": {
      const pageNum = cursor ? Number(cursor) : 1;
      if (!Number.isInteger(pageNum) || pageNum < 1) {
        return yield* new ValidationError({
          message: "TikTok Ads cursor must be a positive integer page number",
          issues: [{ path: "cursor", message: "Invalid page cursor" }],
        });
      }
      const res = yield* listTikTokCampaigns(
        token,
        row.externalAccountId,
        pageNum
      ).pipe(Effect.mapError((err) => mapProviderFailure(row.provider, err)));
      return {
        provider: row.provider,
        accountId: row.id,
        items: res.items.map((item) => ({
          id: item.id,
          name: item.name,
          status: item.status,
          objective: item.objective,
        })),
        nextCursor: res.hasMore ? String(res.page + 1) : null,
      };
    }
    case "linkedin_ads": {
      const res = yield* listLinkedInCampaigns(
        token,
        row.externalAccountId,
        cursor
      ).pipe(Effect.mapError((err) => mapProviderFailure(row.provider, err)));
      return {
        provider: row.provider,
        accountId: row.id,
        items: res.items.map((item) => ({
          id: item.id,
          name: item.name,
          status: item.status,
          objective: item.type,
        })),
        nextCursor: res.nextPageToken,
      };
    }
    case "pinterest_ads": {
      const res = yield* listPinterestCampaigns(
        token,
        row.externalAccountId,
        cursor
      ).pipe(Effect.mapError((err) => mapProviderFailure(row.provider, err)));
      return {
        provider: row.provider,
        accountId: row.id,
        items: res.items.map((item) => ({
          id: item.id,
          name: item.name,
          status: item.status,
          objective: item.objective,
        })),
        nextCursor: res.bookmark,
      };
    }
    case "x_ads": {
      const res = yield* listXCampaigns(
        token,
        row.externalAccountId,
        cursor
      ).pipe(Effect.mapError((err) => mapProviderFailure(row.provider, err)));
      return {
        provider: row.provider,
        accountId: row.id,
        items: res.items.map((item) => ({
          id: item.id,
          name: item.name,
          status: item.status,
          objective: null,
        })),
        nextCursor: res.nextCursor,
      };
    }
    case "snapchat_ads": {
      const items = yield* listSnapchatCampaigns(
        token,
        row.externalAccountId
      ).pipe(Effect.mapError((err) => mapProviderFailure(row.provider, err)));
      return {
        provider: row.provider,
        accountId: row.id,
        items: items.map((item) => ({
          id: item.id,
          name: item.name,
          status: item.status,
          objective: item.objective,
        })),
        nextCursor: null,
      };
    }
    default:
      return yield* new ValidationError({
        message: "Unsupported social advertising provider",
        issues: [],
      });
  }
});

export const getSocialAdAccountReport = Effect.fn(
  "SocialAdvertising.getReport"
)(function* (
  workspaceId: string,
  accountId: string,
  input: typeof SocialAdReportRequest.Type
) {
  const { row, token } = yield* loadActiveAccount(workspaceId, accountId);
  const level = input.level ?? "account";
  switch (row.provider) {
    case "tiktok_ads": {
      const report = yield* tiktokAdsReport(token, {
        advertiserId: row.externalAccountId,
        currency: row.currency,
        timeZone: row.timeZone,
        level,
        since: input.since,
        until: input.until,
      }).pipe(Effect.mapError((err) => mapProviderFailure(row.provider, err)));
      return {
        provider: row.provider,
        accountId: row.id,
        externalAccountId: row.externalAccountId,
        currency: row.currency,
        since: input.since,
        until: input.until,
        rows: report.rows.map((r) => ({
          id: r.id,
          date: r.date,
          impressions: r.impressions,
          clicks: r.clicks,
          spend: r.spend,
          spendUnit: "major" as const,
        })),
      };
    }
    case "linkedin_ads": {
      const report = yield* linkedinAdsReport(token, {
        accountId: row.externalAccountId,
        currency: row.currency,
        level,
        since: input.since,
        until: input.until,
      }).pipe(Effect.mapError((err) => mapProviderFailure(row.provider, err)));
      return {
        provider: row.provider,
        accountId: row.id,
        externalAccountId: row.externalAccountId,
        currency: row.currency,
        since: input.since,
        until: input.until,
        rows: report.rows.map((r) => ({
          id: r.id,
          date: r.date,
          impressions: r.impressions,
          clicks: r.clicks,
          spend: r.spendLocal,
          spendUnit: "major" as const,
        })),
      };
    }
    case "pinterest_ads": {
      const report = yield* pinterestAdsReport(token, {
        adAccountId: row.externalAccountId,
        currency: row.currency,
        level,
        campaignIds: input.campaignIds,
        since: input.since,
        until: input.until,
      }).pipe(Effect.mapError((err) => mapProviderFailure(row.provider, err)));
      return {
        provider: row.provider,
        accountId: row.id,
        externalAccountId: row.externalAccountId,
        currency: row.currency,
        since: input.since,
        until: input.until,
        rows: report.rows.map((r) => ({
          id: r.id,
          date: r.date,
          impressions: r.impressions,
          clicks: r.clicks,
          spend: r.spendMicros,
          spendUnit: "micros" as const,
        })),
      };
    }
    case "x_ads": {
      const entityIds =
        level === "account"
          ? [row.externalAccountId]
          : (input.campaignIds ?? []);
      const report = yield* xAdsReport(token, {
        accountId: row.externalAccountId,
        currency: row.currency,
        entity: level === "account" ? "ACCOUNT" : "CAMPAIGN",
        entityIds,
        since: input.since,
        until: input.until,
      }).pipe(Effect.mapError((err) => mapProviderFailure(row.provider, err)));
      return {
        provider: row.provider,
        accountId: row.id,
        externalAccountId: row.externalAccountId,
        currency: row.currency,
        since: input.since,
        until: input.until,
        rows: report.rows.map((r) => ({
          id: r.id,
          date: r.date,
          impressions: r.impressions,
          clicks: r.clicks,
          spend: r.spendMicros,
          spendUnit: "micros" as const,
        })),
      };
    }
    case "snapchat_ads": {
      if (level !== "account") {
        return yield* new ValidationError({
          message:
            "Snapchat Ads reporting currently supports account-level daily stats",
          issues: [{ path: "level", message: "Must be 'account'" }],
        });
      }
      const report = yield* snapchatAdsReport(token, {
        adAccountId: row.externalAccountId,
        currency: row.currency,
        since: input.since,
        until: input.until,
      }).pipe(Effect.mapError((err) => mapProviderFailure(row.provider, err)));
      return {
        provider: row.provider,
        accountId: row.id,
        externalAccountId: row.externalAccountId,
        currency: row.currency,
        since: input.since,
        until: input.until,
        rows: report.rows.map((r) => ({
          id: r.id,
          date: r.date,
          impressions: r.impressions,
          clicks: r.swipes,
          spend: r.spendMicros,
          spendUnit: "micros" as const,
        })),
      };
    }
    default:
      return yield* new ValidationError({
        message: "Unsupported social advertising provider",
        issues: [],
      });
  }
});
