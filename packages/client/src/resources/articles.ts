import type { ApiClient } from "../client.js";
import { workspaceKeys } from "../keys.js";
import { mutationEffect, resourceEffect } from "../resource.js";
import { defineResourceEffects, type EndpointPayload } from "./shared.js";

export const createArticleEffects = defineResourceEffects(({ client }) => ({
  list: (workspaceId: string, cursor?: string) =>
    resourceEffect({
      queryKey: workspaceKeys.list(workspaceId, "articles", { cursor }),
      effect: () =>
        client.articles.list({
          params: { workspaceId },
          query: cursor === undefined ? {} : { cursor },
        }),
    }),
  get: (workspaceId: string, id: string) =>
    resourceEffect({
      queryKey: workspaceKeys.detail(workspaceId, "articles", id),
      effect: () => client.articles.get({ params: { workspaceId, id } }),
    }),
  create: (workspaceId: string) =>
    mutationEffect({
      mutationKey: workspaceKeys.resource(workspaceId, "articles"),
      effect: (payload: EndpointPayload<ApiClient["articles"]["create"]>) =>
        client.articles.create({ params: { workspaceId }, payload }),
    }),
  save: (workspaceId: string, id: string) =>
    mutationEffect({
      mutationKey: workspaceKeys.detail(workspaceId, "articles", id),
      effect: (payload: EndpointPayload<ApiClient["articles"]["save"]>) =>
        client.articles.save({ params: { workspaceId, id }, payload }),
    }),
  publish: (workspaceId: string, id: string) =>
    mutationEffect({
      mutationKey: workspaceKeys.detail(workspaceId, "articles", id),
      effect: (payload: EndpointPayload<ApiClient["articles"]["publish"]>) =>
        client.articles.publish({ params: { workspaceId, id }, payload }),
    }),
}));
export const createCmsConnectionEffects = defineResourceEffects(
  ({ client }) => ({
    list: (workspaceId: string) =>
      resourceEffect({
        queryKey: workspaceKeys.resource(workspaceId, "cms-connections"),
        effect: () => client.cmsConnections.list({ params: { workspaceId } }),
      }),
    connectWordPress: (workspaceId: string) =>
      mutationEffect({
        mutationKey: workspaceKeys.resource(workspaceId, "cms-connections"),
        effect: (
          payload: EndpointPayload<
            ApiClient["cmsConnections"]["connectWordPress"]
          >
        ) =>
          client.cmsConnections.connectWordPress({
            params: { workspaceId },
            payload,
          }),
      }),
  })
);
