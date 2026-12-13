import type { ConnectionView } from "@delulu/contracts";
import { Effect } from "effect";
import { accountPages } from "../account-pages.js";
import type { ApiClient } from "../client.js";
import { workspaceKeys } from "../keys.js";
import { mutationEffect, resourceEffect } from "../resource.js";
import {
  defineResourceEffects,
  type EndpointPayload,
  type EndpointQuery,
} from "./shared.js";

export type ConnectionsPageQuery = EndpointQuery<
  ApiClient["connections"]["list"]
>;

export const createConnectionEffects = defineResourceEffects(({ client }) => ({
  all: (workspaceId: string) =>
    resourceEffect({
      queryKey: workspaceKeys.list(workspaceId, "connections", { all: true }),
      effect: () =>
        Effect.gen(function* () {
          const pages = accountPages<typeof ConnectionView.Type>();
          while (!pages.complete) {
            const page = yield* client.connections.list({
              params: { workspaceId },
              query: pages.query(),
            });
            const error = pages.append(page);
            if (error) {
              return yield* Effect.fail(error);
            }
          }
          return {
            data: [...pages.accounts.values()],
            total: pages.accounts.size,
          };
        }),
    }),
  list: (workspaceId: string, query: ConnectionsPageQuery = {}) =>
    resourceEffect({
      queryKey: workspaceKeys.list(workspaceId, "connections", query),
      effect: () => client.connections.list({ params: { workspaceId }, query }),
    }),
  media: (
    workspaceId: string,
    id: string,
    query: EndpointQuery<ApiClient["connections"]["media"]>
  ) =>
    resourceEffect({
      queryKey: workspaceKeys.list(workspaceId, "connection-media", {
        id,
        ...query,
      }),
      effect: () =>
        client.connections.media({
          params: { workspaceId, id },
          query,
        }),
    }),
  blueskyPost: (workspaceId: string, id: string, link: string) =>
    resourceEffect({
      queryKey: workspaceKeys.list(workspaceId, "connection-bluesky-post", {
        id,
        link,
      }),
      effect: () =>
        client.connections.blueskyPost({
          params: { workspaceId, id },
          query: { link },
        }),
    }),
  pinterestDestinations: (
    workspaceId: string,
    id: string,
    query: EndpointQuery<ApiClient["connections"]["pinterestDestinations"]>
  ) =>
    resourceEffect({
      queryKey: workspaceKeys.list(
        workspaceId,
        "connection-pinterest-destinations",
        { id, ...query }
      ),
      effect: () =>
        client.connections.pinterestDestinations({
          params: { workspaceId, id },
          query,
        }),
    }),
  youtubeCategories: (workspaceId: string, id: string, regionCode: string) =>
    resourceEffect({
      queryKey: workspaceKeys.list(
        workspaceId,
        "connection-youtube-categories",
        { id, regionCode }
      ),
      effect: () =>
        client.connections.youtubeCategories({
          params: { workspaceId, id },
          query: { regionCode },
        }),
    }),
  tiktokCreatorInfo: (workspaceId: string, id: string) =>
    resourceEffect({
      queryKey: workspaceKeys.detail(
        workspaceId,
        "connection-tiktok-creator-info",
        id
      ),
      effect: () =>
        client.connections.tiktokCreatorInfo({
          params: { workspaceId, id },
        }),
    }),
  remove: (workspaceId: string) =>
    mutationEffect({
      mutationKey: workspaceKeys.resource(workspaceId, "connections"),
      effect: (id: string) =>
        client.connections.remove({ params: { workspaceId, id } }),
    }),
  connectFarcaster: (workspaceId: string) =>
    mutationEffect({
      mutationKey: workspaceKeys.resource(workspaceId, "connections"),
      effect: (
        payload: EndpointPayload<ApiClient["connections"]["connectFarcaster"]>
      ) =>
        client.connections.connectFarcaster({
          params: { workspaceId },
          payload,
        }),
    }),
  mint: (workspaceId: string, platform: string) =>
    mutationEffect({
      mutationKey: workspaceKeys.resource(workspaceId, "connections"),
      effect: (payload: EndpointPayload<ApiClient["connections"]["mint"]>) =>
        client.connections.mint({
          params: { workspaceId, platform },
          payload,
        }),
    }),
  confirmTransfer: (workspaceId: string, id: string) =>
    mutationEffect({
      mutationKey: workspaceKeys.detail(workspaceId, "connections", id),
      effect: (
        payload: EndpointPayload<ApiClient["connections"]["confirmTransfer"]>
      ) =>
        client.connections.confirmTransfer({
          params: { workspaceId, id },
          payload,
        }),
    }),
}));
