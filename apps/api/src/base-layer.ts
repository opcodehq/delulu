import { makeTokenCipher, TokenCipher } from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import {
  AccountBillingWebhookService,
  AdminService,
  AdvertisingApps,
  AgencyCustomerService,
  AgencyFundingService,
  AgencyService,
  AgentChannelService,
  AgentWorkspaceService,
  AnalyticsService,
  ApiKeyVerifier,
  ArticlePublishingConfig,
  ArticleService,
  AsTokenService,
  AuthorizationService,
  AutomationEngine,
  AutomationKvNamespace,
  AutomationKvService,
  AutomationService,
  AutomationSessionService,
  BillingAccountService,
  BillingOwnerTransfers,
  BillingProviderConfig,
  BillingProviderService,
  BillingReconciliation,
  BillingService,
  BillingWebhookApplication,
  BrandService,
  CalendarWebhookConfig,
  CancellationService,
  ChannelMessageService,
  ChannelMessagingConfig,
  ClerkAdminService,
  ClerkSyncService,
  ClerkTokenVerifier,
  CmsAppConfig,
  CmsHttp,
  ConnectionStateService,
  ConnectionsService,
  DeploymentConfig,
  DmDispatchService,
  EntitlementPolicy,
  IdentityService,
  JobService,
  LifecycleService,
  MaintenanceScheduler,
  MediaService,
  MembershipService,
  MessagingService,
  makeAnalyticsCacheLayer,
  makeMemoryAnalyticsCacheLayer,
  OAuthFlowService,
  PooledQuotaReservations,
  PostService,
  ProductAnalytics,
  QuotaGuard,
  R2Service,
  RateLimiterService,
  ReviewService,
  SetupService,
  ShareLinkService,
  ShareReviewConfig,
  SignedIngress,
  TelegramBotApi,
  TranscriptionCheckoutConfig,
  TranscriptionCheckoutService,
  TranscriptionService,
  VerifiedRecipientService,
  WebhookDeliveryService,
  WebhookIngressService,
  WebhookSecrets,
  WordPressHttp,
  WordPressOAuthConfig,
  WorkspaceAccessService,
  WorkspaceFileService,
  WorkspaceWebhookConfig,
} from "@delulu/services";
import { PgClient } from "@effect/sql-pg";
import { String as EffectString, Layer, Redacted } from "effect";
import type { AppServices } from "./app";
import {
  AutomationProviderLive,
  PaymentWebhookSinkLive,
} from "./automation-providers";
import { channelLinkGatewayLayer } from "./channel-link-gateway";
import {
  agentRuntimeProviderLayer,
  authConfigLayer,
  databaseUrl,
  domainConfigLayers,
  type Env,
  postHogConfigLayer,
} from "./env";
import { jobTransportLayer } from "./job-runtime";
import { LiveInsightsProviderLive } from "./live-insights";
import { messagingProvidersLayer } from "./messaging-providers";

/**
 * Build the per-request service environment from the Worker `env`. Rate limiting
 * uses the Cloudflare bindings when present, else an in-memory limiter (local
 * dev / `wrangler dev`). Postgres comes via Hyperdrive in production.
 */
export interface BaseLayerOverrides {
  readonly pg?: ReturnType<typeof makePgLayer>;
  readonly clerk?: Layer.Layer<ClerkTokenVerifier>;
  readonly clerkAdmin?: Layer.Layer<ClerkAdminService>;
  readonly rateLimiter?: Layer.Layer<RateLimiterService>;
  readonly billingProvider?: Layer.Layer<BillingProviderService>;
}

export const makePgLayer = (env: Env) =>
  PgClient.layer({
    types: makePostgresTypes(),
    url: Redacted.make(databaseUrl(env)),
    transformQueryNames: EffectString.camelToSnake,
    transformResultNames: EffectString.snakeToCamel,
    transformJson: false,
  });

export const makeBaseLayer = (
  env: Env,
  overrides: BaseLayerOverrides = {}
): Layer.Layer<AppServices> => {
  // Transform column names only, NOT keys inside jsonb values. Content graphs
  // contain data-derived ids that recursive key transforms can corrupt.
  const Pg = overrides.pg ?? makePgLayer(env);
  const Config = authConfigLayer(env);
  const Deployment = DeploymentConfig.layer({
    mode:
      env.DELULU_DEPLOYMENT_MODE === "self_hosted" ? "self_hosted" : "hosted",
    registrationEnabled: env.DELULU_REGISTRATION_ENABLED !== "false",
    version: env.DELULU_VERSION ?? "development",
    communityApiRatePerMinute: Number(
      env.DELULU_COMMUNITY_API_RATE_PER_MINUTE ?? 120
    ),
  });
  const Entitlements = EntitlementPolicy.layer.pipe(Layer.provide(Deployment));
  // Server-side product analytics. Disabled (fully inert) when POSTHOG_KEY is
  // unset. Flushes buffered events on layer dispose, which upstream runs inside
  // ctx.waitUntil for both the fetch and scheduled handlers. Defined early so it
  // can be provided into services that capture events (ClerkSync, billing).
  const Telemetry = ProductAnalytics.layer.pipe(
    Layer.provide(postHogConfigLayer(env))
  );
  const AsToken = AsTokenService.layer;
  const Clerk = overrides.clerk ?? ClerkTokenVerifier.layer;
  const [ClerkAdminConfig, ConnectionConfig, R2Config] =
    domainConfigLayers(env);
  const Authorization = AuthorizationService.layer;
  const Jobs = JobService.layer.pipe(Layer.provide(jobTransportLayer(env)));
  const QuotaReservations = PooledQuotaReservations.layer.pipe(
    Layer.provide(Jobs)
  );
  const Quota = QuotaGuard.layer.pipe(
    Layer.provide([Entitlements, QuotaReservations])
  );
  const ClerkAdmin =
    overrides.clerkAdmin ??
    ClerkAdminService.layer.pipe(Layer.provide(ClerkAdminConfig));
  const ConnectionState = ConnectionStateService.layer.pipe(
    Layer.provide(ConnectionConfig)
  );
  const Cipher = Layer.succeed(
    TokenCipher,
    TokenCipher.of(makeTokenCipher(env.ENCRYPTION_SECRET ?? ""))
  );
  const R2 = R2Service.layer.pipe(Layer.provide(R2Config));
  const AgentRuntime = agentRuntimeProviderLayer(env);
  const AgentWorkspaces = AgentWorkspaceService.layer.pipe(
    Layer.provide([AgentRuntime, Cipher])
  );
  const WorkspaceFiles = WorkspaceFileService.layer.pipe(
    Layer.provide([R2, Quota])
  );
  const Access = WorkspaceAccessService.layer.pipe(
    Layer.provide([MembershipService.layer, Authorization, Entitlements])
  );
  const Posts = PostService.layer.pipe(Layer.provide([Jobs, Quota]));
  const Articles = ArticleService.layer.pipe(
    Layer.provide([
      Access,
      Cipher,
      Jobs,
      Quota,
      WordPressHttp.layer,
      Layer.succeed(ArticlePublishingConfig, {
        enabled: env.DELULU_ARTICLE_PUBLISHING_ENABLED === "true",
      }),
      Layer.succeed(WordPressOAuthConfig, {
        clientId: env.WORDPRESS_COM_CLIENT_ID ?? "",
        clientSecret: env.WORDPRESS_COM_CLIENT_SECRET ?? "",
        redirectUri: env.WORDPRESS_COM_REDIRECT_URI ?? "",
      }),
      CmsHttp.layer,
      Layer.succeed(CmsAppConfig, {
        shopify: {
          clientId: env.SHOPIFY_CLIENT_ID ?? "",
          clientSecret: env.SHOPIFY_CLIENT_SECRET ?? "",
          redirectUri: env.SHOPIFY_REDIRECT_URI ?? "",
        },
        wix: {
          appId: env.WIX_APP_ID ?? "",
          appSecret: env.WIX_APP_SECRET ?? "",
          redirectUri: env.WIX_REDIRECT_URI ?? "",
          shareUrlId: env.WIX_SHARE_URL_ID ?? "",
        },
        webflow: {
          clientId: env.WEBFLOW_CLIENT_ID ?? "",
          clientSecret: env.WEBFLOW_CLIENT_SECRET ?? "",
          redirectUri: env.WEBFLOW_REDIRECT_URI ?? "",
        },
      }),
    ])
  );
  const ChannelMessages = ChannelMessageService.layer.pipe(
    Layer.provide([
      Access,
      Cipher,
      Jobs,
      Quota,
      TelegramBotApi.layer,
      Layer.succeed(ChannelMessagingConfig, {
        enabled: env.DELULU_CHANNEL_MESSAGES_ENABLED === "true",
      }),
    ])
  );
  const Reviews = ReviewService.layer.pipe(Layer.provide([Jobs, Posts]));
  const ShareLinks = ShareLinkService.layer.pipe(
    Layer.provide([
      Posts,
      Cipher,
      Layer.succeed(
        ShareReviewConfig,
        env.BRAND_REVIEW_HOSTS && env.BRAND_DOMAIN_RECHECKS
          ? {
              hosts: env.BRAND_REVIEW_HOSTS,
              bindings: env.BRAND_DOMAIN_RECHECKS,
            }
          : null
      ),
    ])
  );
  const Media = MediaService.layer.pipe(Layer.provide([Jobs, R2, Quota]));
  const AutomationKvBinding = env.AUTOMATION_KV
    ? Layer.succeed(
        AutomationKvNamespace,
        AutomationKvNamespace.of(env.AUTOMATION_KV)
      )
    : AutomationKvService.memoryLayer();
  const Messaging = MessagingService.layer.pipe(
    Layer.provide([messagingProvidersLayer(env), Jobs])
  );
  const Lifecycle = LifecycleService.layer.pipe(
    Layer.provide([Messaging, Jobs])
  );
  const Connections = ConnectionsService.layer.pipe(
    Layer.provide([
      ConnectionState,
      Cipher,
      AutomationKvBinding,
      Lifecycle,
      Quota,
    ])
  );
  const Admin = AdminService.layer.pipe(Layer.provide([ClerkAdmin, Jobs]));
  const AnalyticsCache = env.EDGE_CACHE_KV
    ? makeAnalyticsCacheLayer(env.EDGE_CACHE_KV)
    : makeMemoryAnalyticsCacheLayer();
  const LiveInsights = LiveInsightsProviderLive.pipe(Layer.provide(Cipher));
  const Analytics = AnalyticsService.layer.pipe(
    Layer.provide([AnalyticsCache, LiveInsights, Jobs])
  );
  const Billing = BillingService.layer;
  const BillingTransfers = BillingOwnerTransfers.layer;
  const BillingProviderConfigLayer = Layer.succeed(
    BillingProviderConfig,
    BillingProviderConfig.of({
      apiKey: env.DODO_PAYMENTS_API_KEY ?? "",
      environment:
        env.DODO_PAYMENTS_ENVIRONMENT === "live_mode"
          ? "live_mode"
          : "test_mode",
      appBaseUrl: env.APP_BASE_URL ?? "http://localhost:3000",
    })
  );
  const BillingProvider =
    overrides.billingProvider ??
    BillingProviderService.layer.pipe(
      Layer.provide(BillingProviderConfigLayer)
    );
  const AgencyFunding = AgencyFundingService.layer.pipe(
    Layer.provide([BillingProvider, Entitlements])
  );
  const AccountBillingWebhooks = AccountBillingWebhookService.layer.pipe(
    Layer.provide([BillingProviderConfigLayer, Jobs])
  );
  const Cancellations = CancellationService.layer.pipe(
    Layer.provide([
      BillingProvider,
      BillingProviderConfigLayer,
      Messaging,
      R2,
      Jobs,
    ])
  );
  const CalendarConfig = Layer.succeed(
    CalendarWebhookConfig,
    CalendarWebhookConfig.of({
      secret: env.CAL_WEBHOOK_SECRET ?? "",
      eventSlug: env.CAL_RETENTION_EVENT_SLUG ?? "retention",
    })
  );
  const BillingWebhooks = BillingWebhookApplication.layer.pipe(
    Layer.provide([Telemetry, Jobs])
  );
  const BillingReconcile = BillingReconciliation.layer;
  const Maintenance = MaintenanceScheduler.layer;
  const Transcriptions = TranscriptionService.layer;
  const TranscriptionCheckoutConfigLayer = Layer.succeed(
    TranscriptionCheckoutConfig,
    TranscriptionCheckoutConfig.of({
      apiKey: env.DODO_PAYMENTS_API_KEY ?? "",
      environment:
        env.DODO_PAYMENTS_ENVIRONMENT === "live_mode"
          ? "live_mode"
          : "test_mode",
      returnUrl: env.APP_BASE_URL ?? "http://localhost:3000",
    })
  );
  const TranscriptionCheckout = TranscriptionCheckoutService.layer.pipe(
    Layer.provide(TranscriptionCheckoutConfigLayer)
  );
  const Setup = SetupService.layer.pipe(
    Layer.provide([ClerkAdmin, Entitlements])
  );
  const AutomationKv = AutomationKvService.layer.pipe(
    Layer.provide(AutomationKvBinding)
  );
  const Automations = AutomationService.layer.pipe(
    Layer.provide([AutomationKv, Jobs])
  );
  const AutomationSessions = AutomationSessionService.layer.pipe(
    Layer.provide(AutomationKv)
  );
  const AutomationProviders = AutomationProviderLive.pipe(
    Layer.provide(Cipher)
  );
  const DmDispatch = DmDispatchService.layer.pipe(
    Layer.provide([AutomationProviders, Quota, QuotaReservations])
  );
  const AutomationRuntime = AutomationEngine.layer.pipe(
    Layer.provide([
      Automations,
      AutomationSessions,
      DmDispatch,
      AutomationProviders,
    ])
  );
  const WebhookDeliveries = WebhookDeliveryService.layer;
  const ClerkSync = ClerkSyncService.layer.pipe(
    Layer.provide([IdentityService.layer, Telemetry])
  );
  const PaymentSink = PaymentWebhookSinkLive.pipe(
    Layer.provide([BillingWebhooks, AccountBillingWebhooks, Messaging, Setup])
  );
  const WebhookSecretConfig = Layer.succeed(
    WebhookSecrets,
    WebhookSecrets.of({
      metaAppSecret: env.META_APP_SECRET ?? "",
      metaVerifyToken: env.META_VERIFY_TOKEN ?? "",
      clerkSigningSecret: env.CLERK_WEBHOOK_SECRET ?? "",
      dodoSigningSecret: env.DODO_WEBHOOK_SECRET ?? "",
      timestampToleranceSeconds: 300,
    })
  );
  const WebhookVerification = SignedIngress.layer.pipe(
    Layer.provide(WebhookSecretConfig)
  );
  const WebhookIngress = WebhookIngressService.layer.pipe(
    Layer.provide([
      WebhookDeliveries,
      AutomationRuntime,
      ClerkSync,
      PaymentSink,
    ])
  );

  const RateLimiter =
    overrides.rateLimiter ??
    (env.RL_API_20 && env.RL_API_60 && env.RL_API_120 && env.RL_SESSION_300
      ? RateLimiterService.workersLayer({
          api20: env.RL_API_20,
          api60: env.RL_API_60,
          api120: env.RL_API_120,
          session300: env.RL_SESSION_300,
        })
      : RateLimiterService.inMemoryLayer());
  const OAuthFlow = OAuthFlowService.layer.pipe(
    Layer.provide(MembershipService.layer)
  );

  return Layer.mergeAll(
    Cipher,
    IdentityService.layer,
    AgencyService.layer,
    AgencyCustomerService.layer.pipe(
      Layer.provide([
        VerifiedRecipientService.layer.pipe(Layer.provide(ClerkAdminConfig)),
        Messaging,
      ])
    ),
    AgencyFunding,
    AccountBillingWebhooks,
    BillingAccountService.layer,
    BrandService.layer,
    MembershipService.layer,
    ApiKeyVerifier.layer,
    OAuthFlow,
    Quota,
    RateLimiter,
    Telemetry,
    Deployment,
    Entitlements,
    AsToken,
    Clerk,
    Config,
    Authorization,
    Jobs,
    Layer.succeed(WorkspaceWebhookConfig, {
      analyticsWorkspaceIds: new Set(
        (env.DELULU_ANALYTICS_WEBHOOK_WORKSPACES ?? "")
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean)
      ),
      workspaceIds: new Set(
        (env.DELULU_WEBHOOK_WORKSPACES ?? "")
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean)
      ),
      token: env.DELULU_WEBHOOK_SVIX_TOKEN
        ? Redacted.make(env.DELULU_WEBHOOK_SVIX_TOKEN)
        : undefined,
    }),
    // A return address opts this deployment in to offering its own ad apps.
    Layer.succeed(AdvertisingApps, {
      ...(env.META_ADS_REDIRECT_URI &&
        env.FACEBOOK_CLIENT_ID &&
        env.FACEBOOK_CLIENT_SECRET && {
          meta: {
            appId: env.FACEBOOK_CLIENT_ID,
            secret: Redacted.make(env.FACEBOOK_CLIENT_SECRET),
            redirectUri: env.META_ADS_REDIRECT_URI,
          },
        }),
      ...(env.GOOGLE_ADS_REDIRECT_URI &&
        env.GOOGLE_CLIENT_ID &&
        env.GOOGLE_CLIENT_SECRET && {
          google: {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: Redacted.make(env.GOOGLE_CLIENT_SECRET),
            redirectUri: env.GOOGLE_ADS_REDIRECT_URI,
          },
        }),
    }),
    ClerkAdmin,
    ClerkAdminConfig,
    ConnectionState,
    R2,
    AgentRuntime,
    AgentWorkspaces,
    AgentChannelService.layer,
    channelLinkGatewayLayer(env),
    WorkspaceFiles,
    Access,
    Posts,
    Articles,
    ChannelMessages,
    Reviews,
    ShareLinks,
    Media,
    Connections,
    Admin,
    Analytics,
    Automations,
    Billing,
    BillingProvider,
    Cancellations,
    CalendarConfig,
    Messaging,
    Lifecycle,
    BillingTransfers,
    BillingWebhooks,
    BillingReconcile,
    Maintenance,
    Transcriptions,
    TranscriptionCheckout,
    Setup,
    QuotaReservations,
    WebhookVerification,
    WebhookIngress
  ).pipe(
    Layer.provide(AsToken),
    Layer.provide(Config),
    Layer.provide(Entitlements),
    Layer.provideMerge(Pg),
    // Postgres connection-build failures become defects (500), not a typed
    // requirement leak into the handler.
    Layer.orDie
  );
};
