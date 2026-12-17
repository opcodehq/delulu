import { HttpApi, OpenApi } from "effect/http-api";
import { AgencyGroup } from "./agency";
import { AgencyCancellationsGroup } from "./agency-cancellations";
import { AgencyCustomersGroup } from "./agency-customers";
import { AgencyFundingGroup } from "./agency-funding";
import { AgentChannelsGroup } from "./agent-channels";
import {
  AgentComputerGroup,
  AgentGroup,
  WorkspaceFilesGroup,
} from "./agent-workspace";
import { AnalyticsGroup } from "./analytics";
import { ArticlesGroup, CmsConnectionsGroup } from "./articles";
import { AutomationsGroup } from "./automations";
import { BillingGroup } from "./billing";
import { BillingAccountsGroup } from "./billing-accounts";
import { PublicBrandsGroup, WorkspaceBrandsGroup } from "./brands";
import {
  ChannelDestinationsGroup,
  ChannelMessagesGroup,
} from "./channel-messages";
import { HealthGroup } from "./health";
import { InstanceGroup } from "./instance";
import { MeGroup } from "./me";
import { PublicSharesGroup, ShareLinksGroup } from "./sharing";
import { SocialAdvertisingGroup } from "./social-advertising";
import { TranscriptionsGroup } from "./transcriptions";
import {
  AdminGroup,
  ConnectionsGroup,
  MediaGroups,
  PostsGroup,
  ReviewsGroup,
} from "./workspace";
import { WorkspaceWebhooksGroup } from "./workspace-webhooks";

export * from "./agency";
export * from "./agency-cancellations";
export * from "./agency-customers";
export * from "./agency-funding";
export * from "./agent-channels";
export * from "./agent-workspace";
export * from "./analytics";
export * from "./articles";
export * from "./automations";
export * from "./billing";
export * from "./billing-accounts";
export * from "./brands";
export * from "./channel-messages";
export * from "./clerk-webhooks";
export * from "./errors";
export * from "./health";
export * from "./instance";
export * from "./me";
export * from "./middleware";
export * from "./sharing";
export * from "./social-advertising";
export * from "./transcriptions";
export * from "./webhooks";
export * from "./workspace";
export * from "./workspace-webhooks";

/**
 * The single typed API contract shared by every backend consumer (#142/#148).
 *
 * M1 surfaces the health probe and the identity tier (`/v1/me`,
 * `/v1/me/workspaces`). Workspace-tier domain resources land in M2. The OAuth
 * 2.1 AS is served as plain routes in `apps/api` (its wire formats — urlencoded
 * requests, snake_case JSON, RFC 8414/9728 metadata, 302 redirects — sit
 * deliberately outside the house HttpApi conventions).
 */
export const Api = HttpApi.make("deluluApi")
  .add(HealthGroup)
  .add(InstanceGroup)
  .add(MeGroup)
  .add(AgencyGroup)
  .add(AgencyCancellationsGroup)
  .add(AgencyCustomersGroup)
  .add(AgencyFundingGroup)
  .add(ArticlesGroup)
  .add(CmsConnectionsGroup)
  .add(ChannelMessagesGroup)
  .add(ChannelDestinationsGroup)
  .add(BillingAccountsGroup)
  .add(PublicBrandsGroup)
  .add(WorkspaceBrandsGroup)
  .add(PostsGroup)
  .add(ReviewsGroup)
  .add(ShareLinksGroup)
  .add(PublicSharesGroup)
  .add(MediaGroups)
  .add(ConnectionsGroup)
  .add(AdminGroup)
  .add(AnalyticsGroup)
  .add(AutomationsGroup)
  .add(BillingGroup)
  .add(TranscriptionsGroup)
  .add(AgentGroup)
  .add(AgentChannelsGroup)
  .add(AgentComputerGroup)
  .add(WorkspaceFilesGroup)
  .add(WorkspaceWebhooksGroup)
  .add(SocialAdvertisingGroup)
  .annotate(OpenApi.Title, "Delulu API")
  .annotate(OpenApi.Version, "1.0.0")
  .annotate(
    OpenApi.Description,
    "Typed API contract shared by every backend consumer."
  );
