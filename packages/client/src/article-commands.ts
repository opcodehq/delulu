import {
  ArticleCreate,
  ArticlePublicationCommand,
  ArticleSave,
  CmsDestinationInput,
} from "@delulu/core/domain/article";
import type { ApiClient } from "./client.js";
import { decode, identifier } from "./command-input.js";
import type { EffectRunner } from "./effect.js";

export function articleCommands(
  client: ApiClient,
  run: EffectRunner["run"],
  workspaceId: string
) {
  const workspace = { workspaceId: identifier(workspaceId) };
  const article = (id: string) => ({ ...workspace, id: identifier(id) });
  const publication = (id: string, publicationId: string) => ({
    ...article(id),
    publicationId: identifier(publicationId),
  });
  return {
    sites: () => run(client.cmsConnections.list({ params: workspace })),
    destinationChoices: (connectionId: string, collectionId?: string) =>
      run(
        client.cmsConnections.destinationChoices({
          params: { ...workspace, id: identifier(connectionId) },
          query:
            collectionId === undefined
              ? {}
              : { collectionId: identifier(collectionId) },
        })
      ),
    configureDestination: (connectionId: string, input: unknown) =>
      run(
        client.cmsConnections.configureDestination({
          params: { ...workspace, id: identifier(connectionId) },
          payload: decode(CmsDestinationInput, input, "CMS destination"),
        })
      ),
    list: (cursor?: string) =>
      run(
        client.articles.list({
          params: workspace,
          query: cursor === undefined ? {} : { cursor },
        })
      ),
    get: (id: string) => run(client.articles.get({ params: article(id) })),
    create: (input: unknown) =>
      run(
        client.articles.create({
          params: workspace,
          payload: decode(ArticleCreate, input, "article create"),
        })
      ),
    save: (id: string, input: unknown) =>
      run(
        client.articles.save({
          params: article(id),
          payload: decode(ArticleSave, input, "article save"),
        })
      ),
    publish: (id: string, input: unknown) =>
      run(
        client.articles.publish({
          params: article(id),
          payload: decode(
            ArticlePublicationCommand,
            input,
            "article publication"
          ),
        })
      ),
    cancel: (id: string, publicationId: string) =>
      run(client.articles.cancel({ params: publication(id, publicationId) })),
    retry: (id: string, publicationId: string) =>
      run(client.articles.retry({ params: publication(id, publicationId) })),
    reconcile: (id: string, publicationId: string, remoteId: string) =>
      run(
        client.articles.reconcile({
          params: publication(id, publicationId),
          payload: { remoteId },
        })
      ),
  };
}
