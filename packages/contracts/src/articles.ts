import {
  ArticleCreate,
  ArticlePublicationCommand,
  ArticlePublicationView,
  ArticleSave,
  ArticleView,
  CmsAuthorizationCallback,
  CmsAuthorizationProvider,
  CmsAuthorizationResult,
  CmsAuthorizationStart,
  CmsConnectionView,
  CmsDestinationChoices,
  CmsDestinationInput,
  WordPressConnect,
} from "@delulu/core/domain/article";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import {
  ConflictErrorResponse,
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ProviderUnavailableErrorResponse,
  ValidationErrorResponse,
} from "./errors";
import { Authentication } from "./middleware";

const workspace = { workspaceId: Schema.String };
const resource = { ...workspace, id: Schema.String };
const errors = [
  ConflictErrorResponse,
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ValidationErrorResponse,
  ProviderUnavailableErrorResponse,
];
export const ArticlesGroup = HttpApiGroup.make("articles")
  .add(
    HttpApiEndpoint.get("list", "/", {
      params: workspace,
      query: {
        cursor: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
      },
      success: Schema.Struct({
        data: Schema.Array(ArticleView),
        nextCursor: Schema.NullOr(Schema.String),
      }),
      error: errors,
    }),
    HttpApiEndpoint.post("create", "/", {
      params: workspace,
      payload: ArticleCreate,
      success: ArticleView,
      error: errors,
    }),
    HttpApiEndpoint.get("get", "/:id", {
      params: resource,
      success: ArticleView,
      error: errors,
    }),
    HttpApiEndpoint.patch("save", "/:id", {
      params: resource,
      payload: ArticleSave,
      success: ArticleView,
      error: errors,
    }),
    HttpApiEndpoint.post("publish", "/:id/publications", {
      params: resource,
      payload: ArticlePublicationCommand,
      success: ArticlePublicationView,
      error: errors,
    }),
    HttpApiEndpoint.post("cancel", "/:id/publications/:publicationId/cancel", {
      params: { ...resource, publicationId: Schema.String },
      success: ArticlePublicationView,
      error: errors,
    }),
    HttpApiEndpoint.post("retry", "/:id/publications/:publicationId/retry", {
      params: { ...resource, publicationId: Schema.String },
      success: ArticlePublicationView,
      error: errors,
    }),
    HttpApiEndpoint.post(
      "reconcile",
      "/:id/publications/:publicationId/reconcile",
      {
        params: { ...resource, publicationId: Schema.String },
        payload: Schema.Struct({
          remoteId: Schema.String.check(
            Schema.isMinLength(1),
            Schema.isMaxLength(200),
            Schema.isPattern(/^[A-Za-z0-9:/_-]+$/)
          ),
        }),
        success: ArticlePublicationView,
        error: errors,
      }
    )
  )
  .middleware(Authentication)
  .prefix("/v1/workspaces/:workspaceId/articles")
  .annotate(OpenApi.Title, "Articles");
export const CmsConnectionsGroup = HttpApiGroup.make("cmsConnections")
  .add(
    HttpApiEndpoint.get("list", "/", {
      params: workspace,
      success: Schema.Struct({
        data: Schema.Array(CmsConnectionView),
        wordpressComAvailable: Schema.Boolean,
        selfHostedAvailable: Schema.Boolean,
        providers: Schema.Struct({
          shopify: Schema.Boolean,
          wix: Schema.Boolean,
          webflow: Schema.Boolean,
        }),
        unavailableReason: Schema.NullOr(Schema.String),
      }),
      error: errors,
    }),
    HttpApiEndpoint.post("connectWordPress", "/wordpress", {
      params: workspace,
      payload: WordPressConnect,
      success: CmsConnectionView,
      error: errors,
    }),
    HttpApiEndpoint.delete("disconnect", "/:id", {
      params: resource,
      success: Schema.Struct({ disconnected: Schema.Boolean }),
      error: errors,
    }),
    HttpApiEndpoint.post("beginWordPressCom", "/wordpress-com/authorize", {
      params: workspace,
      success: Schema.Struct({ url: Schema.String }),
      error: errors,
    }),
    HttpApiEndpoint.post("completeWordPressCom", "/wordpress-com/complete", {
      params: workspace,
      payload: Schema.Struct({ state: Schema.String, code: Schema.String }),
      success: CmsConnectionView,
      error: errors,
    }),
    HttpApiEndpoint.post("beginAuthorization", "/authorize/:provider", {
      params: { ...workspace, provider: CmsAuthorizationProvider },
      payload: CmsAuthorizationStart,
      success: Schema.Struct({ url: Schema.String }),
      error: errors,
    }),
    HttpApiEndpoint.post("completeAuthorization", "/complete/:provider", {
      params: { ...workspace, provider: CmsAuthorizationProvider },
      payload: CmsAuthorizationCallback,
      success: CmsAuthorizationResult,
      error: errors,
    }),
    HttpApiEndpoint.get("destinationChoices", "/:id/destination-choices", {
      params: resource,
      query: { collectionId: Schema.optional(Schema.String) },
      success: CmsDestinationChoices,
      error: errors,
    }),
    HttpApiEndpoint.put("configureDestination", "/:id/destination", {
      params: resource,
      payload: CmsDestinationInput,
      success: CmsConnectionView,
      error: errors,
    })
  )
  .middleware(Authentication)
  .prefix("/v1/workspaces/:workspaceId/cms-connections")
  .annotate(OpenApi.Title, "CMS connections");
