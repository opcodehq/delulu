import type {
  ArticlePublicationView,
  ArticleView,
  CmsConnectionView,
} from "@delulu/core/domain/article";
import {
  ArticleCreate,
  ArticlePublicationCommand,
  ArticleSave,
  WordPressConnect,
} from "@delulu/core/domain/article";
import { Schema } from "effect";

const now = "2026-12-08T12:00:00.000Z";
const articlePath =
  /^\/v1\/workspaces\/(workspace_[ab])\/(articles|cms-connections)(?:\/(.*))?$/;
const trailingSlash = /\/$/;
export interface ArticleFixtureConfig {
  articles?: ArticleView[];
  articleConflict?: boolean;
  articleWrites?: { workspaceId: string; method: string; body: unknown }[];
  cmsConnections?: CmsConnectionView[];
}
const failure = (code: string, message: string) => ({
  status: 409,
  body: { error: { code, message, details: { resource: "article" } } },
});
export function createArticleFixtures(config: ArticleFixtureConfig) {
  const articles = [...(config.articles ?? [])];
  const connections = [...(config.cmsConnections ?? [])];
  return (
    path: string,
    method: string,
    body: unknown
  ): { status: number; body: unknown } | null => {
    const match = articlePath.exec(path);
    if (!match) {
      return null;
    }
    const [, workspaceId, kind, tail] = match;
    if (kind === "cms-connections") {
      if (!tail && method === "GET") {
        return {
          status: 200,
          body: {
            data: connections.filter(
              (connection) => connection.workspaceId === workspaceId
            ),
            wordpressComAvailable: false,
            selfHostedAvailable: true,
            unavailableReason: null,
          },
        };
      }
      if (tail === "wordpress" && method === "POST") {
        const input = Schema.decodeUnknownSync(WordPressConnect)(body);
        const siteUrl = input.siteUrl.replace(trailingSlash, "");
        const previous = connections.find(
          (connection) =>
            connection.workspaceId === workspaceId &&
            connection.siteUrl === siteUrl
        );
        const connection: CmsConnectionView = {
          id: previous?.id ?? crypto.randomUUID(),
          workspaceId: workspaceId!,
          provider: "wordpress_self_hosted",
          name: input.name,
          siteUrl,
          canPublish: true,
          connectedAt: now,
        };
        if (previous) {
          connections.splice(connections.indexOf(previous), 1, connection);
        } else {
          connections.push(connection);
        }
        return { status: 200, body: connection };
      }
      if (tail && method === "DELETE") {
        const index = connections.findIndex(
          (connection) =>
            connection.workspaceId === workspaceId && connection.id === tail
        );
        if (index >= 0) {
          connections.splice(index, 1);
        }
        return { status: 200, body: { disconnected: index >= 0 } };
      }
      return null;
    }
    if (!tail && method === "GET") {
      return {
        status: 200,
        body: {
          data: articles.filter(
            (article) => article.workspaceId === workspaceId
          ),
        },
      };
    }
    if (!tail && method === "POST") {
      const input = Schema.decodeUnknownSync(ArticleCreate)(body);
      config.articleWrites ??= [];
      config.articleWrites.push({ workspaceId: workspaceId!, method, body });
      const article: ArticleView = {
        id: crypto.randomUUID(),
        workspaceId: workspaceId!,
        draftVersion: 1,
        draftRevisionId: crypto.randomUUID(),
        content: input.content,
        publications: [],
        createdAt: now,
        updatedAt: now,
      };
      articles.push(article);
      return { status: 200, body: article };
    }
    const [id, resource, publicationId, action] = tail?.split("/") ?? [];
    const index = articles.findIndex(
      (article) => article.workspaceId === workspaceId && article.id === id
    );
    const article = articles[index];
    if (!article) {
      return null;
    }
    if (!resource && method === "PATCH") {
      const input = Schema.decodeUnknownSync(ArticleSave)(body);
      config.articleWrites ??= [];
      config.articleWrites.push({ workspaceId: workspaceId!, method, body });
      if (
        config.articleConflict ||
        article.draftVersion !== input.expectedVersion
      ) {
        config.articleConflict = false;
        return failure(
          "ConflictError",
          "This article changed. Reload the latest draft before saving."
        );
      }
      const updated = {
        ...article,
        content: input.content,
        draftVersion: article.draftVersion + 1,
        draftRevisionId: crypto.randomUUID(),
      };
      articles[index] = updated;
      return { status: 200, body: updated };
    }
    if (resource === "publications" && !publicationId && method === "POST") {
      const input = Schema.decodeUnknownSync(ArticlePublicationCommand)(body);
      config.articleWrites ??= [];
      config.articleWrites.push({ workspaceId: workspaceId!, method, body });
      const publication: ArticlePublicationView = {
        id: crypto.randomUUID(),
        articleId: article.id,
        connectionId: input.connectionId,
        revisionId: article.draftRevisionId,
        revisionNumber: article.draftVersion,
        operation: input.operation,
        options: input.options,
        status: "queued",
        scheduledAt: input.scheduledAt ?? now,
        remoteId: null,
        remoteUrl: null,
        error: null,
      };
      articles[index] = {
        ...article,
        publications: [publication, ...article.publications],
      };
      return { status: 200, body: publication };
    }
    if (
      resource === "publications" &&
      publicationId &&
      action === "cancel" &&
      method === "POST"
    ) {
      const selected = article.publications.find(
        (publication) => publication.id === publicationId
      );
      if (!selected) {
        return null;
      }
      const cancelled = { ...selected, status: "cancelled" as const };
      articles[index] = {
        ...article,
        publications: article.publications.map((publication) =>
          publication.id === publicationId ? cancelled : publication
        ),
      };
      return { status: 200, body: cancelled };
    }
    return null;
  };
}
