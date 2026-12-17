export * from "./admin.js";
export * from "./agencies.js";
export * from "./agency-cancellations.js";
export * from "./agency-customers.js";
export * from "./agency-funding.js";
export * from "./agent.js";
export * from "./analytics.js";
export * from "./articles.js";
export * from "./automations.js";
export * from "./billing.js";
export * from "./billing-accounts.js";
export * from "./brands.js";
export * from "./channel-messages.js";
export * from "./connections.js";
export * from "./health.js";
export * from "./me.js";
export * from "./media.js";
export * from "./posts.js";
export * from "./reviews.js";
export * from "./shared.js";
export * from "./shares.js";

import { createAdminEffects } from "./admin.js";
import { createAgencyEffects } from "./agencies.js";
import { createAgencyCancellationEffects } from "./agency-cancellations.js";
import { createAgencyCustomerEffects } from "./agency-customers.js";
import { createAgencyFundingEffects } from "./agency-funding.js";
import { createAgentEffects } from "./agent.js";
import { createAnalyticsEffects } from "./analytics.js";
import {
  createArticleEffects,
  createCmsConnectionEffects,
} from "./articles.js";
import { createAutomationEffects } from "./automations.js";
import { createBillingEffects } from "./billing.js";
import { createBillingAccountEffects } from "./billing-accounts.js";
import { createBrandEffects } from "./brands.js";
import {
  createChannelDestinationEffects,
  createChannelMessageEffects,
} from "./channel-messages.js";
import { createConnectionEffects } from "./connections.js";
import { createHealthEffects } from "./health.js";
import { createMeEffects } from "./me.js";
import { createMediaEffects } from "./media.js";
import { createPostEffects } from "./posts.js";
import { createReviewEffects } from "./reviews.js";
import { defineResourceEffects } from "./shared.js";
import { createShareEffects } from "./shares.js";

export const createResourceEffects = defineResourceEffects((runtime) => ({
  agencies: createAgencyEffects(runtime),
  agencyCancellations: createAgencyCancellationEffects(runtime),
  agencyCustomers: createAgencyCustomerEffects(runtime),
  agencyFunding: createAgencyFundingEffects(runtime),
  articles: createArticleEffects(runtime),
  cmsConnections: createCmsConnectionEffects(runtime),
  channelMessages: createChannelMessageEffects(runtime),
  channelDestinations: createChannelDestinationEffects(runtime),
  billingAccounts: createBillingAccountEffects(runtime),
  brands: createBrandEffects(runtime),
  health: createHealthEffects(runtime),
  me: createMeEffects(runtime),
  posts: createPostEffects(runtime),
  reviews: createReviewEffects(runtime),
  shares: createShareEffects(runtime),
  media: createMediaEffects(runtime),
  connections: createConnectionEffects(runtime),
  admin: createAdminEffects(runtime),
  agent: createAgentEffects(runtime),
  analytics: createAnalyticsEffects(runtime),
  automations: createAutomationEffects(runtime),
  billing: createBillingEffects(runtime),
}));
