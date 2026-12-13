import type { ApiClient } from "../client.js";
import { workspaceKeys } from "../keys.js";
import { mutationEffect, resourceEffect } from "../resource.js";
import { defineResourceEffects, type EndpointPayload } from "./shared.js";

type Messages = ApiClient["channelMessages"];
type Destinations = ApiClient["channelDestinations"];

export const createChannelMessageEffects = defineResourceEffects(
  ({ client }) => ({
    list: (workspaceId: string, cursor?: string) =>
      resourceEffect({
        queryKey: workspaceKeys.list(workspaceId, "channel-messages", {
          cursor,
        }),
        effect: () =>
          client.channelMessages.list({
            params: { workspaceId },
            query: cursor ? { cursor } : {},
          }),
      }),
    create: (workspaceId: string) =>
      mutationEffect({
        mutationKey: workspaceKeys.resource(workspaceId, "channel-messages"),
        effect: (payload: EndpointPayload<Messages["create"]>) =>
          client.channelMessages.create({ params: { workspaceId }, payload }),
      }),
    save: (workspaceId: string, id: string) =>
      mutationEffect({
        mutationKey: workspaceKeys.detail(workspaceId, "channel-messages", id),
        effect: (payload: EndpointPayload<Messages["save"]>) =>
          client.channelMessages.save({ params: { workspaceId, id }, payload }),
      }),
    send: (workspaceId: string, id: string) =>
      mutationEffect({
        mutationKey: workspaceKeys.detail(workspaceId, "channel-messages", id),
        effect: (payload: EndpointPayload<Messages["send"]>) =>
          client.channelMessages.send({ params: { workspaceId, id }, payload }),
      }),
    edit: (workspaceId: string, id: string) =>
      mutationEffect({
        mutationKey: workspaceKeys.detail(workspaceId, "channel-messages", id),
        effect: (payload: EndpointPayload<Messages["edit"]>) =>
          client.channelMessages.edit({ params: { workspaceId, id }, payload }),
      }),
    retry: (workspaceId: string, id: string) =>
      mutationEffect({
        mutationKey: workspaceKeys.detail(workspaceId, "channel-messages", id),
        effect: (deliveryId: string) =>
          client.channelMessages.retry({
            params: { workspaceId, id, deliveryId },
          }),
      }),
    cancel: (workspaceId: string, id: string) =>
      mutationEffect({
        mutationKey: workspaceKeys.detail(workspaceId, "channel-messages", id),
        effect: (deliveryId: string) =>
          client.channelMessages.cancel({
            params: { workspaceId, id, deliveryId },
          }),
      }),
  })
);

export const createChannelDestinationEffects = defineResourceEffects(
  ({ client }) => ({
    list: (workspaceId: string) =>
      resourceEffect({
        queryKey: workspaceKeys.resource(workspaceId, "channel-connections"),
        effect: () =>
          client.channelDestinations.list({ params: { workspaceId } }),
      }),
    connectTelegram: (workspaceId: string) =>
      mutationEffect({
        mutationKey: workspaceKeys.resource(workspaceId, "channel-connections"),
        effect: (payload: EndpointPayload<Destinations["connectTelegram"]>) =>
          client.channelDestinations.connectTelegram({
            params: { workspaceId },
            payload,
          }),
      }),
    connectDiscord: (workspaceId: string) =>
      mutationEffect({
        mutationKey: workspaceKeys.resource(workspaceId, "channel-connections"),
        effect: (payload: EndpointPayload<Destinations["connectDiscord"]>) =>
          client.channelDestinations.connectDiscord({
            params: { workspaceId },
            payload,
          }),
      }),
    connectSlack: (workspaceId: string) =>
      mutationEffect({
        mutationKey: workspaceKeys.resource(workspaceId, "channel-connections"),
        effect: (payload: EndpointPayload<Destinations["connectSlack"]>) =>
          client.channelDestinations.connectSlack({
            params: { workspaceId },
            payload,
          }),
      }),
    addDestination: (workspaceId: string, id: string) =>
      mutationEffect({
        mutationKey: workspaceKeys.resource(workspaceId, "channel-connections"),
        effect: (payload: EndpointPayload<Destinations["addDestination"]>) =>
          client.channelDestinations.addDestination({
            params: { workspaceId, id },
            payload,
          }),
      }),
  })
);
