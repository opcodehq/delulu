import { Api } from "@delulu/contracts";
import type { TokenCipher } from "@delulu/core";
import type {
  AccountBillingWebhookService,
  AdminService,
  AgencyCustomerService,
  AgencyFundingService,
  AgencyService,
  AgentChannelService,
  AgentRuntimeProvider,
  AgentWorkspaceService,
  AnalyticsService,
  ApiKeyVerifier,
  ArticleService,
  AsTokenService,
  AuthConfig,
  AuthorizationService,
  AutomationService,
  BillingAccountService,
  BillingOwnerTransfers,
  BillingProviderService,
  BillingReconciliation,
  BillingService,
  BrandService,
  CalendarWebhookConfig,
  CancellationService,
  ChannelLinkGateway,
  ChannelMessageService,
  ClerkAdminConfig,
  ClerkAdminService,
  ClerkTokenVerifier,
  ConnectionStateService,
  ConnectionsService,
  DeploymentConfig,
  EntitlementPolicy,
  IdentityService,
  JobService,
  LifecycleService,
  MaintenanceScheduler,
  MediaService,
  MembershipService,
  MessagingService,
  OAuthFlowService,
  PostService,
  ProductAnalytics,
  QuotaGuard,
  R2Service,
  RateLimiterService,
  ReviewService,
  SetupService,
  ShareLinkService,
  SignedIngress,
  TranscriptionCheckoutService,
  TranscriptionService,
  WebhookIngressService,
  WorkspaceAccessService,
  WorkspaceFileService,
} from "@delulu/services";
import { Layer } from "effect";
import { HttpMiddleware, HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder, HttpApiScalar } from "effect/http-api";
import type { SqlClient } from "effect/sql";
import { AgencyCancellationHandlersLive } from "./agency-cancellation-handlers";
import { AgencyCustomerHandlersLive } from "./agency-customer-handlers";
import { AgencyFundingHandlersLive } from "./agency-funding-handlers";
import { AgencyHandlersLive } from "./agency-handlers";
import { AgentChannelHandlers } from "./agent-channel-handlers";
import {
  AgentComputerHandlers,
  AgentHandlers,
  WorkspaceFileHandlers,
} from "./agent-workspace-handlers";
import { AnalyticsHandlers } from "./analytics-handlers";
import { ArticleHandlers, CmsConnectionHandlers } from "./article-handlers";
import { AutomationHandlers } from "./automation-handlers";
import { BillingAccountHandlersLive } from "./billing-account-handlers";
import { BillingHandlers } from "./billing-handlers";
import { PublicBrandHandlers, WorkspaceBrandHandlers } from "./brand-handlers";
import {
  ChannelDestinationHandlers,
  ChannelMessageHandlers,
} from "./channel-message-handlers";
import { ConnectionRoutes } from "./connection-routes";
import {
  AdminHandlers,
  ConnectionsHandlers,
  MediaHandlers,
  PostsHandlers,
  ReviewsHandlers,
} from "./domain-handlers";
import { HealthHandlers, InstanceHandlers, MeHandlers } from "./handlers";
import { OAuthRoutes } from "./oauth-routes";
import {
  PublicSharesHandlers,
  ShareLinksHandlers,
} from "./share-link-handlers";
import { TranscriptionHandlers } from "./transcription-handlers";
import { WebhookRoutes } from "./webhook-routes";

/** Everything the assembled routes need a per-request environment to provide. */
export type AppServices =
  | TokenCipher
  | SqlClient.SqlClient
  | DeploymentConfig
  | EntitlementPolicy
  | AuthConfig
  | ClerkTokenVerifier
  | AsTokenService
  | ApiKeyVerifier
  | IdentityService
  | MembershipService
  | OAuthFlowService
  | QuotaGuard
  | ProductAnalytics
  | RateLimiterService
  | AuthorizationService
  | WorkspaceAccessService
  | JobService
  | LifecycleService
  | PostService
  | MediaService
  | MaintenanceScheduler
  | MessagingService
  | R2Service
  | ConnectionsService
  | ConnectionStateService
  | ReviewService
  | ShareLinkService
  | AdminService
  | AgencyService
  | AgencyCustomerService
  | AgencyFundingService
  | AccountBillingWebhookService
  | ArticleService
  | ChannelMessageService
  | BillingAccountService
  | BrandService
  | AgentRuntimeProvider
  | AgentWorkspaceService
  | AgentChannelService
  | ChannelLinkGateway
  | ClerkAdminConfig
  | WorkspaceFileService
  | AnalyticsService
  | AutomationService
  | BillingService
  | BillingProviderService
  | CancellationService
  | CalendarWebhookConfig
  | BillingOwnerTransfers
  | BillingReconciliation
  | TranscriptionService
  | TranscriptionCheckoutService
  | SetupService
  | SignedIngress
  | WebhookIngressService
  | ClerkAdminService;

export interface WebHandlerOptions {
  readonly allowedOrigins: readonly string[];
}

/**
 * Assemble the typed HttpApi (health + me), Scalar docs, `/openapi.json`, and
 * the plain OAuth AS routes into a single fetch handler, provided by `base`
 * (built per Worker env). Built once per env object and memoized by the caller.
 */
export const buildWebHandler = (
  base: Layer.Layer<AppServices>,
  options: WebHandlerOptions = { allowedOrigins: [] }
) => {
  const ApiRoutes = HttpApiBuilder.layer(Api, {
    openapiPath: "/openapi.json",
  }).pipe(
    Layer.provide([
      HealthHandlers,
      InstanceHandlers,
      MeHandlers,
      AgencyHandlersLive,
      AgencyCustomerHandlersLive,
      AgencyFundingHandlersLive,
      AgencyCancellationHandlersLive,
      ArticleHandlers,
      CmsConnectionHandlers,
      ChannelMessageHandlers,
      ChannelDestinationHandlers,
      BillingAccountHandlersLive,
      PublicBrandHandlers,
      WorkspaceBrandHandlers,
      PostsHandlers,
      ReviewsHandlers,
      ShareLinksHandlers,
      PublicSharesHandlers,
      MediaHandlers,
      ConnectionsHandlers,
      AdminHandlers,
      AnalyticsHandlers,
      AutomationHandlers,
      BillingHandlers,
      TranscriptionHandlers,
      AgentHandlers,
      AgentChannelHandlers,
      AgentComputerHandlers,
      WorkspaceFileHandlers,
    ])
  );

  const DocsRoute = HttpApiScalar.layer(Api, { path: "/docs" });
  const CorsMiddleware = HttpRouter.middleware(
    HttpMiddleware.cors({
      allowedOrigins: (origin) => options.allowedOrigins.includes(origin),
      // Empty ⇒ reflect the browser's Access-Control-Request-Headers. The typed
      // client attaches trace-propagation headers (W3C `traceparent`/`tracestate`
      // and Zipkin `b3`); reflecting avoids enumerating an open-ended set. The
      // origin allowlist above is the real access boundary; auth is enforced
      // per-route regardless of which headers are sent.
      allowedHeaders: [],
      exposedHeaders: ["retry-after"],
      maxAge: 86_400,
    }),
    { global: true }
  );

  const AllRoutes = Layer.mergeAll(
    ApiRoutes,
    DocsRoute,
    OAuthRoutes,
    ConnectionRoutes,
    WebhookRoutes
  ).pipe(
    Layer.provide(CorsMiddleware),
    Layer.provide(base),
    Layer.provide(HttpServer.layerServices)
  );

  return HttpRouter.toWebHandler(AllRoutes);
};
