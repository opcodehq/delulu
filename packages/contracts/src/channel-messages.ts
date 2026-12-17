import {
  ChannelConnectionView,
  ChannelDeliveryResolve,
  ChannelDeliveryView,
  ChannelDestinationAdd,
  ChannelDestinationView,
  ChannelMessageCreate,
  ChannelMessageEdit,
  ChannelMessageSave,
  ChannelMessageSend,
  ChannelMessageView,
  DiscordWebhookConnect,
  SlackBotConnect,
  TelegramBotConnect,
} from "@delulu/core/domain/channel-message";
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
const delivery = { ...resource, deliveryId: Schema.String };
const errors = [
  ConflictErrorResponse,
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ValidationErrorResponse,
  ProviderUnavailableErrorResponse,
];
const Deliveries = Schema.Struct({ data: Schema.Array(ChannelDeliveryView) });

export const ChannelMessagesGroup = HttpApiGroup.make("channelMessages")
  .add(
    HttpApiEndpoint.get("list", "/", {
      params: workspace,
      query: {
        cursor: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
      },
      success: Schema.Struct({
        data: Schema.Array(ChannelMessageView),
        nextCursor: Schema.NullOr(Schema.String),
      }),
      error: errors,
    }),
    HttpApiEndpoint.post("create", "/", {
      params: workspace,
      payload: ChannelMessageCreate,
      success: ChannelMessageView,
      error: errors,
    }),
    HttpApiEndpoint.get("get", "/:id", {
      params: resource,
      success: ChannelMessageView,
      error: errors,
    }),
    HttpApiEndpoint.patch("save", "/:id", {
      params: resource,
      payload: ChannelMessageSave,
      success: ChannelMessageView,
      error: errors,
    }),
    HttpApiEndpoint.post("send", "/:id/deliveries", {
      params: resource,
      payload: ChannelMessageSend,
      success: Deliveries,
      error: errors,
    }),
    HttpApiEndpoint.post("edit", "/:id/edits", {
      params: resource,
      payload: ChannelMessageEdit,
      success: Deliveries,
      error: errors,
    }),
    HttpApiEndpoint.post("cancel", "/:id/deliveries/:deliveryId/cancel", {
      params: delivery,
      success: ChannelDeliveryView,
      error: errors,
    }),
    HttpApiEndpoint.post("retry", "/:id/deliveries/:deliveryId/retry", {
      params: delivery,
      success: ChannelDeliveryView,
      error: errors,
    }),
    HttpApiEndpoint.post("resolve", "/:id/deliveries/:deliveryId/resolve", {
      params: delivery,
      payload: ChannelDeliveryResolve,
      success: ChannelDeliveryView,
      error: errors,
    })
  )
  .middleware(Authentication)
  .prefix("/v1/workspaces/:workspaceId/channel-messages")
  .annotate(OpenApi.Title, "Channel messages");

export const ChannelDestinationsGroup = HttpApiGroup.make("channelDestinations")
  .add(
    HttpApiEndpoint.get("list", "/", {
      params: workspace,
      success: Schema.Struct({
        connections: Schema.Array(ChannelConnectionView),
        destinations: Schema.Array(ChannelDestinationView),
        available: Schema.Boolean,
        unavailableReason: Schema.NullOr(Schema.String),
      }),
      error: errors,
    }),
    HttpApiEndpoint.post("connectTelegram", "/telegram", {
      params: workspace,
      payload: TelegramBotConnect,
      success: ChannelConnectionView,
      error: errors,
    }),
    HttpApiEndpoint.post("connectDiscord", "/discord", {
      params: workspace,
      payload: DiscordWebhookConnect,
      success: ChannelConnectionView,
      error: errors,
    }),
    HttpApiEndpoint.post("connectSlack", "/slack", {
      params: workspace,
      payload: SlackBotConnect,
      success: ChannelConnectionView,
      error: errors,
    }),
    HttpApiEndpoint.delete("disconnect", "/:id", {
      params: resource,
      success: Schema.Struct({ disconnected: Schema.Boolean }),
      error: errors,
    }),
    HttpApiEndpoint.post("addDestination", "/:id/destinations", {
      params: resource,
      payload: ChannelDestinationAdd,
      success: ChannelDestinationView,
      error: errors,
    }),
    HttpApiEndpoint.delete(
      "removeDestination",
      "/destinations/:destinationId",
      {
        params: { ...workspace, destinationId: Schema.String },
        success: Schema.Struct({ removed: Schema.Boolean }),
        error: errors,
      }
    )
  )
  .middleware(Authentication)
  .prefix("/v1/workspaces/:workspaceId/channel-connections")
  .annotate(OpenApi.Title, "Channel connections");
