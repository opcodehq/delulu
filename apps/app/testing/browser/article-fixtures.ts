import type {
  ArticlePublicationView,
  ArticleView,
  CmsConnectionView,
} from "@delulu/core/domain/article";
import {
  ArticleCreate,
  ArticlePublicationCommand,
  ArticleSave,
  CmsAuthorizationCallback,
  type CmsDestinationChoices,
  CmsDestinationInput,
  WordPressConnect,
} from "@delulu/core/domain/article";
import { Schema } from "effect";

const now = "2026-12-08T12:00:00.000Z";
const articlePath =
  /^\/v1\/workspaces\/(workspace_[ab])\/(articles|cms-connections)(?:\/(.*))?$/;
const trailingSlash = /\/$/;
export interface ArticleFixtureConfig {
  articles?: ArticleView[];
  holdArticleList?: boolean;
  articleConflict?: boolean;
  articleWrites?: { workspaceId: string; method: string; body: unknown }[];
  cmsConnections?: CmsConnectionView[];
  /** Provider availability; providers default to unavailable. */
  wordpressComAvailable?: boolean;
  cmsProviders?: { shopify: boolean; wix: boolean; webflow: boolean };
  /** Destination choices by connection id. */
  cmsChoices?: Record<string, CmsDestinationChoices>;
  /** Sites offered by a Webflow callback before one is chosen. */
  webflowSites?: { id: string; name: string }[];
  cmsWrites?: { method: string; path: string; body: unknown }[];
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
    body: unknown,
    query: URLSearchParams
  ): { status: number; body: unknown } | null => {
    const cursor = query.get("cursor");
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
            wordpressComAvailable: config.wordpressComAvailable ?? false,
            selfHostedAvailable: true,
            providers: config.cmsProviders ?? {
              shopify: false,
              wix: false,
              webflow: false,
            },
            unavailableReason: null,
          },
        };
      }
      if (
        tail === "wordpress-com/authorize" &&
        method === "POST" &&
        config.wordpressComAvailable
      ) {
        return {
          status: 200,
          body: {
            url: new URL(
              "/articles/wordpress-callback?state=wordpress-pending&code=wp-code",
              location.origin
            ).href,
          },
        };
      }
      if (tail === "wordpress-com/complete" && method === "POST") {
        config.cmsWrites ??= [];
        config.cmsWrites.push({ method, path, body });
        const connection: CmsConnectionView = {
          id: crypto.randomUUID(),
          workspaceId: workspaceId!,
          provider: "wordpress_com",
          name: "Editorial",
          siteUrl: "https://editorial.example.com",
          canPublish: true,
          destination: null,
          ready: true,
          connectedAt: now,
        };
        connections.push(connection);
        return { status: 200, body: connection };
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
          destination: null,
          ready: true,
          connectedAt: now,
        };
        if (previous) {
          connections.splice(connections.indexOf(previous), 1, connection);
        } else {
          connections.push(connection);
        }
        return { status: 200, body: connection };
      }
      const [connectionId, action] = tail?.split("/") ?? [];
      const existing = connections.find(
        (connection) =>
          connection.workspaceId === workspaceId &&
          connection.id === connectionId
      );
      if (existing && action === "destination-choices" && method === "GET") {
        const key = query.has("wixTerms")
          ? `${existing.id}?${query}`
          : existing.id;
        const choices = config.cmsChoices?.[key];
        return choices ? { status: 200, body: choices } : null;
      }
      if (existing && action === "destination" && method === "PUT") {
        const input = Schema.decodeUnknownSync(CmsDestinationInput)(body);
        config.cmsWrites ??= [];
        config.cmsWrites.push({ method, path, body });
        const choices = config.cmsChoices?.[existing.id];
        const label =
          input.provider === "shopify" && choices?.provider === "shopify"
            ? `${choices.blogs.find((blog) => blog.id === input.blogId)?.name} · ${input.authorName}`
            : input.provider === "wix" && choices?.provider === "wix"
              ? `Author: ${choices.members.find((member) => member.id === input.memberId)?.name}`
              : input.provider === "webflow" && choices?.provider === "webflow"
                ? `Collection: ${choices.collections.find((collection) => collection.id === input.collectionId)?.name}`
                : null;
        const updated = { ...existing, destination: label, ready: true };
        connections.splice(connections.indexOf(existing), 1, updated);
        return { status: 200, body: updated };
      }
      if (
        connectionId === "complete" &&
        action === "webflow" &&
        method === "POST"
      ) {
        const input = Schema.decodeUnknownSync(CmsAuthorizationCallback)(body);
        config.cmsWrites ??= [];
        config.cmsWrites.push({ method, path, body });
        if (input.siteId === undefined) {
          return {
            status: 200,
            body: { connection: null, sites: config.webflowSites ?? [] },
          };
        }
        const site = config.webflowSites?.find(
          (candidate) => candidate.id === input.siteId
        );
        if (!site) {
          return null;
        }
        const connection: CmsConnectionView = {
          id: `cms_${site.id}`,
          workspaceId: workspaceId!,
          provider: "webflow",
          name: site.name,
          siteUrl: `https://${site.id}.webflow.io`,
          canPublish: true,
          destination: null,
          ready: false,
          connectedAt: now,
        };
        connections.push(connection);
        return { status: 200, body: { connection, sites: [] } };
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
      const visible = articles.filter(
        (item) => item.workspaceId === workspaceId
      );
      const offset = cursor === null ? 0 : Number(cursor);
      if (!Number.isInteger(offset) || offset < 0) {
        return null;
      }
      return {
        status: 200,
        body: {
          data: visible.slice(offset, offset + 100),
          nextCursor:
            visible.length > offset + 100 ? String(offset + 100) : null,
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
      articles.unshift(article);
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
    if (!resource && method === "GET") {
      return { status: 200, body: article };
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
      articles.splice(index, 1);
      articles.unshift(updated);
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
        remoteLiveId: null,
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
