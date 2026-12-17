import { AdvertisingDay } from "@delulu/core/domain/advertising";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import {
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ProviderUnavailableErrorResponse,
  ValidationErrorResponse,
} from "./errors";
import { Authentication } from "./middleware";

const WorkspacePath = { workspaceId: Schema.String };
const AccountPath = {
  workspaceId: Schema.String,
  accountId: Schema.String,
};
const socialAdvertisingErrors = [
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ValidationErrorResponse,
  ProviderUnavailableErrorResponse,
];

export const SocialAdProvider = Schema.Literals([
  "tiktok_ads",
  "linkedin_ads",
  "pinterest_ads",
  "x_ads",
  "snapchat_ads",
]);
export type SocialAdProvider = typeof SocialAdProvider.Type;

export const SocialAdAccountSummary = Schema.Struct({
  id: Schema.String,
  workspaceId: Schema.String,
  provider: SocialAdProvider,
  externalAccountId: Schema.String,
  accountName: Schema.String,
  currency: Schema.String,
  timeZone: Schema.String,
  tokenExpiresAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

export const ConnectSocialAdAccountRequest = Schema.Struct({
  provider: SocialAdProvider,
  externalAccountId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  accountName: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
  timeZone: Schema.optional(
    Schema.NonEmptyString.check(Schema.isMaxLength(128))
  ),
  accessToken: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  tokenExpiresAt: Schema.optional(Schema.NullOr(Schema.String)),
});

export const SocialAdAccountListResponse = Schema.Struct({
  items: Schema.Array(SocialAdAccountSummary),
});

export const SocialAdCampaignItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.String,
  objective: Schema.NullOr(Schema.String),
});

export const SocialAdCampaignListResponse = Schema.Struct({
  provider: SocialAdProvider,
  accountId: Schema.String,
  items: Schema.Array(SocialAdCampaignItem),
  nextCursor: Schema.NullOr(Schema.String),
});

export const SocialAdReportRequest = Schema.Struct({
  since: AdvertisingDay,
  until: AdvertisingDay,
  level: Schema.optional(Schema.Literals(["account", "campaign"])),
  campaignIds: Schema.optional(
    Schema.Array(Schema.NonEmptyString).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(20)
    )
  ),
});

export const SocialAdDailyMetricRow = Schema.Struct({
  id: Schema.String,
  date: AdvertisingDay,
  impressions: Schema.String,
  clicks: Schema.String,
  spend: Schema.String,
  spendUnit: Schema.Literals(["major", "micros"]),
});

export const SocialAdReportResponse = Schema.Struct({
  provider: SocialAdProvider,
  accountId: Schema.String,
  externalAccountId: Schema.String,
  currency: Schema.String,
  since: AdvertisingDay,
  until: AdvertisingDay,
  rows: Schema.Array(SocialAdDailyMetricRow),
});

export const DisconnectSocialAdAccountResponse = Schema.Struct({
  disconnected: Schema.Boolean,
  accountId: Schema.String,
});

export const SocialAdvertisingGroup = HttpApiGroup.make("socialAdvertising")
  .add(
    HttpApiEndpoint.get("listAccounts", "/accounts", {
      params: WorkspacePath,
      success: SocialAdAccountListResponse,
      error: socialAdvertisingErrors,
    }).annotate(
      OpenApi.Summary,
      "List connected social advertising accounts in a workspace"
    ),
    HttpApiEndpoint.post("connectAccount", "/accounts", {
      params: WorkspacePath,
      payload: ConnectSocialAdAccountRequest,
      success: SocialAdAccountSummary,
      error: socialAdvertisingErrors,
    }).annotate(
      OpenApi.Summary,
      "Connect or update a social advertising account grant"
    ),
    HttpApiEndpoint.delete("disconnectAccount", "/accounts/:accountId", {
      params: AccountPath,
      success: DisconnectSocialAdAccountResponse,
      error: socialAdvertisingErrors,
    }).annotate(
      OpenApi.Summary,
      "Revoke and disconnect a social advertising account grant"
    ),
    HttpApiEndpoint.get("listCampaigns", "/accounts/:accountId/campaigns", {
      params: AccountPath,
      query: { cursor: Schema.optional(Schema.String) },
      success: SocialAdCampaignListResponse,
      error: socialAdvertisingErrors,
    }).annotate(
      OpenApi.Summary,
      "List campaigns for a connected social advertising account"
    ),
    HttpApiEndpoint.post("getReport", "/accounts/:accountId/reports", {
      params: AccountPath,
      payload: SocialAdReportRequest,
      success: SocialAdReportResponse,
      error: socialAdvertisingErrors,
    }).annotate(
      OpenApi.Summary,
      "Fetch daily advertising metrics for a connected social ad account"
    )
  )
  .middleware(Authentication)
  .prefix("/v1/workspaces/:workspaceId/advertising")
  .annotate(OpenApi.Title, "Social Advertising");
