import {
  ArticleCreate,
  ArticlePublicationCommand,
  ArticleSave,
} from "@delulu/core/domain/article";
import { Schema } from "effect";
import type { ApiClient } from "./client.js";
import type { EffectRunner } from "./effect.js";

const pathId = /^[a-zA-Z0-9_-]+$/;
function identifier(value: string) {
  if (!pathId.test(value)) {
    throw new Error("Invalid resource ID");
  }
  return value;
}
function decode<S extends Schema.Decoder<unknown, never>>(
  schema: S,
  input: unknown,
  operation: string
) {
  try {
    return Schema.decodeUnknownSync(schema)(input, {
      onExcessProperty: "error",
    });
  } catch {
    // Schema diagnostics may include the entire unpublished document.
    throw new Error("Invalid article " + operation + " payload");
  }
}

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
          payload: decode(ArticleCreate, input, "create"),
        })
      ),
    save: (id: string, input: unknown) =>
      run(
        client.articles.save({
          params: article(id),
          payload: decode(ArticleSave, input, "save"),
        })
      ),
    publish: (id: string, input: unknown) =>
      run(
        client.articles.publish({
          params: article(id),
          payload: decode(ArticlePublicationCommand, input, "publication"),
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
