import { createHmac } from "node:crypto";
import {
  type AuthContext,
  MediaId,
  MemberId,
  makeId,
  makeTokenCipher,
  TokenCipher,
  WorkspaceId,
} from "@delulu/core";
import type { ArticlePublicationCommand } from "@delulu/core/domain/article";
import type { ArticleContent } from "@delulu/core/domain/content";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgencyService } from "../../src/agency";
import {
  ArticlePublishingConfig,
  ArticleService,
  CmsAppConfig,
  WordPressOAuthConfig,
} from "../../src/articles";
import { AuthorizationService } from "../../src/authorization";
import {
  CmsHttp,
  type CmsHttpRequest,
  CmsRequestError,
} from "../../src/cms-http";
import { DeploymentConfig } from "../../src/deployment";
import { EntitlementPolicy } from "../../src/entitlements";
import { IdentityService } from "../../src/identity";
import { type JobIntent, JobTransport } from "../../src/job-transport";
import { JobService } from "../../src/jobs";
import { MembershipService } from "../../src/membership";
import { QuotaGuard } from "../../src/quota";
import { PooledQuotaReservations } from "../../src/quota-reservations";
import {
  WordPressHttp,
  type WordPressRequest,
  WordPressRequestError,
} from "../../src/wordpress-http";
import { WorkspaceAccessService } from "../../src/workspace-access";
import { provisionPaidSubscription } from "./paid-subscription";
import { productTestAuthConfig } from "./product-policy";

const content = (
  title = "First selected title"
): typeof ArticleContent.Type => ({
  title,
  summary: "An article summary",
  document: {
    version: 1,
    blocks: [
      {
        type: "heading",
        level: 2,
        children: [{ type: "text", text: "Heading", marks: ["bold"] }],
      },
      {
        type: "paragraph",
        children: [
          { type: "text", text: "A <safe> article" },
          {
            type: "link",
            text: "Read more",
            href: "https://example.com/story",
          },
        ],
      },
    ],
  },
});
const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: false,
});
const session = (userId: AuthContext["userId"]): AuthContext => ({
  userId,
  credential: "session",
  scopes: "full",
});
const wordpressInput = {
  name: "Editorial site",
  siteUrl: "https://example.com/blog/",
  username: "editor",
  applicationPassword: "test application password",
};
const fixture = Effect.gen(function* () {
  const identity = yield* IdentityService;
  const owner = yield* identity.resolve({ sub: crypto.randomUUID() });
  const stranger = yield* identity.resolve({ sub: crypto.randomUUID() });
  const workspaceId = owner.personalWorkspace!.id;
  const auth = session(owner.user.id);
  const articles = yield* ArticleService;
  const connection = yield* articles.connectWordPress(
    auth,
    workspaceId,
    wordpressInput
  );
  return {
    auth,
    workspaceId,
    connection,
    strangerAuth: session(stranger.user.id),
    strangerWorkspaceId: stranger.personalWorkspace!.id,
  };
});
const command = (
  connectionId: string,
  overrides: Partial<typeof ArticlePublicationCommand.Type> = {}
): typeof ArticlePublicationCommand.Type => ({
  expectedVersion: 1,
  connectionId,
  operation: "create",
  options: { status: "publish" },
  idempotencyKey: crypto.randomUUID(),
  ...overrides,
});

const testApps = {
  shopify: {
    clientId: "shopify-client",
    clientSecret: "shopify-app-secret",
    redirectUri: "https://app.example.com/articles/shopify-callback",
  },
  wix: {
    appId: "wix-app",
    appSecret: "wix-app-secret",
    redirectUri: "https://app.example.com/articles/wix-callback",
    shareUrlId: "",
  },
  webflow: {
    clientId: "webflow-client",
    clientSecret: "webflow-app-secret",
    redirectUri: "https://app.example.com/articles/webflow-callback",
  },
};
const harness = (
  respond?: (
    input: WordPressRequest
  ) => Effect.Effect<unknown, WordPressRequestError>,
  mode: "self_hosted" | "hosted" = "self_hosted",
  hostedPublishingEnabled = false,
  cmsRespond?: (
    input: CmsHttpRequest
  ) => Effect.Effect<unknown, CmsRequestError>
) => {
  const deployment = DeploymentConfig.layer({
    mode,
    registrationEnabled: true,
    version: "test",
    communityApiRatePerMinute: 100,
  });
  const policy = EntitlementPolicy.layer.pipe(Layer.provide(deployment));
  const access = WorkspaceAccessService.layer.pipe(
    Layer.provide([MembershipService.layer, AuthorizationService.layer, policy])
  );
  const requests: WordPressRequest[] = [];
  const cmsRequests: CmsHttpRequest[] = [];
  const prepared: JobIntent[] = [];
  const cms = Layer.succeed(
    CmsHttp,
    CmsHttp.of({
      request: (input) => {
        cmsRequests.push(input);
        return cmsRespond
          ? cmsRespond(input)
          : Effect.fail(
              new CmsRequestError({
                message: `Unhandled provider request: ${input.method} ${input.url}`,
                outcome: "rejected",
              })
            );
      },
    })
  );
  const transport = Layer.succeed(
    JobTransport,
    JobTransport.of({
      prepare: async (intent) => {
        prepared.push(intent);
      },
    })
  );
  const http = Layer.succeed(
    WordPressHttp,
    WordPressHttp.of({
      selfHostedAvailable: true,
      request: (input) => {
        requests.push(input);
        if (input.path.startsWith("users/me")) {
          return Effect.succeed({
            id: 7,
            name: "Editorial user",
            roles: ["editor"],
            capabilities: {
              edit_posts: true,
              publish_posts: true,
              upload_files: true,
            },
            _links: {},
          });
        }
        return respond
          ? respond(input)
          : Effect.succeed({
              id: 101,
              link: "https://example.com/blog/story",
              status: "publish",
              content: { raw: (input.body as { content: string }).content },
              title: { raw: (input.body as { title: string }).title },
              excerpt: { raw: (input.body as { excerpt: string }).excerpt },
              _links: {},
            });
      },
    })
  );
  const Jobs = JobService.layer.pipe(Layer.provide(transport));
  const Reservations = PooledQuotaReservations.layer.pipe(
    Layer.provide([productTestAuthConfig, Jobs])
  );
  const Quota = QuotaGuard.layer.pipe(
    Layer.provide([policy, productTestAuthConfig, Reservations])
  );
  const Articles = ArticleService.layer.pipe(
    Layer.provide([
      access,
      Layer.succeed(ArticlePublishingConfig, {
        enabled: hostedPublishingEnabled,
      }),
      Quota,
      policy,
      http,
      JobService.layer.pipe(Layer.provide(transport)),
      Layer.succeed(
        TokenCipher,
        TokenCipher.of(makeTokenCipher("article-test-secret"))
      ),
      Layer.succeed(WordPressOAuthConfig, {
        clientId: "test-client",
        clientSecret: "test-secret",
        redirectUri: "https://app.example.com/articles/wordpress-callback",
      }),
      cms,
      Layer.succeed(CmsAppConfig, testApps),
    ])
  );
  const app = Layer.mergeAll(
    Articles,
    IdentityService.layer,
    AgencyService.layer
  ).pipe(Layer.provideMerge(Pg));
  return {
    requests,
    cmsRequests,
    prepared,
    run: <A, E>(
      effect: Effect.Effect<
        A,
        E,
        ArticleService | IdentityService | AgencyService | SqlClient.SqlClient
      >
    ) => Effect.runPromise(effect.pipe(Effect.provide(app))),
  };
};
afterEach(() => vi.restoreAllMocks());

describe("article revision and CMS publishing", () => {
  it("keeps hosted article capacity gated before the account quota integration is enabled", async () => {
    const h = harness(undefined, "hosted");
    await h.run(
      Effect.gen(function* () {
        const owner = yield* (yield* IdentityService).resolve({
          sub: crypto.randomUUID(),
        });
        yield* provisionPaidSubscription(owner.user.id);
        const auth = session(owner.user.id);
        const workspaceId = owner.personalWorkspace!.id;
        const articles = yield* ArticleService;
        expect(yield* articles.connections(auth, workspaceId)).toMatchObject({
          wordpressComAvailable: false,
          selfHostedAvailable: false,
          unavailableReason: expect.any(String),
        });
        expect(
          (yield* articles
            .create(auth, workspaceId, {
              content: content(),
              idempotencyKey: crypto.randomUUID(),
            })
            .pipe(Effect.flip))._tag
        ).toBe("ForbiddenError");
        expect(
          (yield* articles
            .connectWordPress(auth, workspaceId, wordpressInput)
            .pipe(Effect.flip))._tag
        ).toBe("ForbiddenError");
        expect(h.requests).toHaveLength(0);
      })
    );
  });
  it("deduplicates creation, preserves typed blocks and isolates reads", async () => {
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const key = crypto.randomUUID();
        const created = yield* Effect.all(
          Array.from({ length: 4 }, () =>
            articles.create(f.auth, f.workspaceId, {
              content: content(),
              idempotencyKey: key,
            })
          ),
          { concurrency: "unbounded" }
        );
        expect(new Set(created.map((article) => article.id)).size).toBe(1);
        expect(created[0]!.content).toEqual(content());
        expect(
          (yield* articles
            .create(f.auth, f.workspaceId, {
              content: content("Changed"),
              idempotencyKey: key,
            })
            .pipe(Effect.flip))._tag
        ).toBe("ConflictError");
        expect(
          (yield* articles
            .get(f.strangerAuth, f.workspaceId, created[0]!.id)
            .pipe(Effect.flip))._tag
        ).toBe("ForbiddenError");
        expect((yield* articles.list(f.auth, f.workspaceId)).data).toHaveLength(
          1
        );
        const connectionView = (yield* articles.connections(
          f.auth,
          f.workspaceId
        )).data[0]!;
        expect(Object.keys(connectionView)).not.toContain(
          "encryptedCredentials"
        );
        const sql = yield* SqlClient.SqlClient;
        const secrets = yield* sql<{
          encryptedCredentials: string;
        }>`SELECT encrypted_credentials FROM cms_connections WHERE id = ${f.connection.id}`;
        expect(secrets[0]!.encryptedCredentials).not.toContain("Basic");
        expect(secrets[0]!.encryptedCredentials).not.toContain("password");
      })
    );
  });

  it("serializes concurrent saves and freezes the selected revision after later edits", async () => {
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const article = yield* articles.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        const publication = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        const saves = yield* Effect.all(
          ["New title A", "New title B"].map((title) =>
            articles
              .save(f.auth, f.workspaceId, article.id, {
                expectedVersion: 1,
                content: content(title),
              })
              .pipe(Effect.result)
          ),
          { concurrency: "unbounded" }
        );
        expect(
          saves.filter((result) => result._tag === "Success")
        ).toHaveLength(1);
        expect(
          saves.filter((result) => result._tag === "Failure")
        ).toHaveLength(1);
        yield* articles.executePublication(f.workspaceId, publication.id);
        const updated = yield* articles.get(f.auth, f.workspaceId, article.id);
        expect(updated.draftVersion).toBe(2);
        expect(updated.publications[0]).toMatchObject({
          revisionNumber: 1,
          status: "succeeded",
          remoteId: "101",
        });
        const write = h.requests.find((request) => request.method === "POST")!;
        expect(write.body).toMatchObject({
          title: "First selected title",
          content:
            '<h2><strong>Heading</strong></h2>\n<p>A &lt;safe&gt; article<a href="https://example.com/story">Read more</a></p>',
          excerpt: "An article summary",
          status: "publish",
        });
        const sql = yield* SqlClient.SqlClient;
        expect(
          (yield* sql`UPDATE article_revisions SET content = '{}'::jsonb WHERE id = ${article.draftRevisionId}`.pipe(
            Effect.result
          ))._tag
        ).toBe("Failure");
      })
    );
    expect(
      h.prepared.filter(
        (intent) => intent.job?.payload._tag === "PublishArticle"
      )
    ).toHaveLength(1);
  });

  it("preserves remote identity through disconnect/reconnect and explicitly updates without create fallback", async () => {
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const article = yield* articles.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        const initial = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        yield* articles.executePublication(f.workspaceId, initial.id);
        yield* articles.disconnect(f.auth, f.workspaceId, f.connection.id);
        const reconnected = yield* articles.connectWordPress(
          f.auth,
          f.workspaceId,
          {
            ...wordpressInput,
            applicationPassword: "rotated application password",
          }
        );
        expect(reconnected.id).toBe(f.connection.id);
        const edited = yield* articles.save(f.auth, f.workspaceId, article.id, {
          expectedVersion: 1,
          content: content("Updated title"),
        });
        const update = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(reconnected.id, {
            operation: "update",
            expectedVersion: edited.draftVersion,
          })
        );
        yield* articles.executePublication(f.workspaceId, update.id);
        const writes = h.requests.filter(
          (request) => request.method === "POST"
        );
        expect(writes.map((request) => request.path)).toEqual([
          "posts",
          "posts/101",
        ]);
        expect(writes[1]!.authorization).not.toBe(writes[0]!.authorization);
        expect(
          (yield* articles.get(
            f.auth,
            f.workspaceId,
            article.id
          )).publications.find((p) => p.id === update.id)
        ).toMatchObject({
          operation: "update",
          remoteId: "101",
          status: "succeeded",
        });
      })
    );
  });

  it("preserves WordPress site IDs and reconciles only the selected author, media and terms", async () => {
    let author = 9;
    let excerpt = "Old summary";
    const h = harness((request) =>
      Effect.succeed({
        id: 101,
        status: "publish",
        author,
        featured_media: 91,
        categories: [7, 4],
        tags: [9],
        slug: "launch",
        link: "https://example.com/launch",
        title: { raw: "First selected title" },
        excerpt: { raw: excerpt },
        content: {
          raw:
            request.method === "POST"
              ? ""
              : '<h2><strong>Heading</strong></h2>\n<p>A &lt;safe&gt; article<a href="https://example.com/story">Read more</a></p>',
        },
      })
    );
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const service = yield* ArticleService;
        const article = yield* service.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        const publication = yield* service.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id, {
            options: {
              status: "publish",
              authorId: 8,
              featuredMediaId: 91,
              categories: [4, 7],
              tags: [9],
              slug: "launch",
            },
          })
        );
        yield* service.executePublication(f.workspaceId, publication.id);
        const writes = h.requests.filter((r) => r.method === "POST");
        expect(writes).toHaveLength(1);
        expect(writes[0]?.body).toMatchObject({
          author: 8,
          featured_media: 91,
          categories: [4, 7],
          tags: [9],
          slug: "launch",
        });
        expect(writes[0]?.body).not.toHaveProperty("authorId");
        expect(
          (yield* service.get(f.auth, f.workspaceId, article.id))
            .publications[0]
        ).toMatchObject({ status: "unknown", remoteId: "101" });
        const reconcile = () =>
          service.reconcile(
            f.auth,
            f.workspaceId,
            article.id,
            publication.id,
            "101"
          );
        expect((yield* reconcile().pipe(Effect.flip))._tag).toBe(
          "ConflictError"
        );
        author = 8;
        expect((yield* reconcile().pipe(Effect.flip))._tag).toBe(
          "ConflictError"
        );
        excerpt = "An article summary";
        expect(yield* reconcile()).toMatchObject({
          status: "succeeded",
          remoteId: "101",
        });
        expect(h.requests.filter((r) => r.method === "POST")).toHaveLength(1);
      })
    );
  });

  it.each([
    "reconnect",
    "demotion",
  ] as const)("discards a matching read after %s during reconciliation", async (change) => {
    let duringRead: Effect.Effect<void> = Effect.void;
    const h = harness((request) =>
      request.method === "POST"
        ? Effect.fail(
            new WordPressRequestError({
              message: "Lost response",
              outcome: "unknown",
            })
          )
        : duringRead.pipe(
            Effect.andThen(
              Effect.succeed({
                id: 101,
                link: "https://example.com/story",
                status: "publish",
                title: { raw: "First selected title" },
                excerpt: { raw: "An article summary" },
                content: {
                  raw: '<h2><strong>Heading</strong></h2>\n<p>A &lt;safe&gt; article<a href="https://example.com/story">Read more</a></p>',
                },
              })
            )
          )
    );
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const service = yield* ArticleService;
        const sql = yield* SqlClient.SqlClient;
        const article = yield* createArticle(f.auth, f.workspaceId);
        const publication = yield* service.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        yield* service.executePublication(f.workspaceId, publication.id);
        duringRead = (
          change === "reconnect"
            ? sql`UPDATE cms_connections SET connected_at=connected_at+interval '1 microsecond' WHERE id=${f.connection.id}`
            : sql`UPDATE workspace_members SET role='viewer' WHERE workspace_id=${f.workspaceId} AND user_id=${f.auth.userId}`
        ).pipe(Effect.asVoid, Effect.orDie);
        const reconcile = () =>
          service.reconcile(
            f.auth,
            f.workspaceId,
            article.id,
            publication.id,
            "101"
          );
        expect(yield* reconcile().pipe(Effect.result)).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: change === "reconnect" ? "ConflictError" : "ForbiddenError",
          },
        });
        expect(
          (yield* sql`SELECT status,remote_id FROM article_publications WHERE id=${publication.id}`)[0]
        ).toMatchObject({ status: "unknown", remoteId: null });
        duringRead = Effect.void;
        if (change === "demotion") {
          yield* sql`UPDATE workspace_members SET role='admin' WHERE workspace_id=${f.workspaceId} AND user_id=${f.auth.userId}`;
        }
        expect(yield* reconcile()).toMatchObject({
          status: "succeeded",
          remoteId: "101",
        });
        expect(h.requests.filter((r) => r.method === "POST")).toHaveLength(1);
      })
    );
  });

  it("does not report a second remote identity as reconciled when another review wins", async () => {
    const both = Promise.withResolvers<void>();
    let reads = 0;
    const h = harness((request) => {
      if (request.method === "POST") {
        return Effect.fail(
          new WordPressRequestError({
            message: "Response lost",
            outcome: "unknown",
          })
        );
      }
      return Effect.promise(async () => {
        if (++reads === 2) {
          both.resolve();
        }
        await both.promise;
        return {
          id: request.path.startsWith("posts/101?") ? 101 : 202,
          link: "https://example.com/story",
          status: "publish",
          title: { raw: "First selected title" },
          excerpt: { raw: "An article summary" },
          content: {
            raw: '<h2><strong>Heading</strong></h2>\n<p>A &lt;safe&gt; article<a href="https://example.com/story">Read more</a></p>',
          },
        };
      });
    });
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const service = yield* ArticleService;
        const article = yield* service.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        const publication = yield* service.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        yield* service.executePublication(f.workspaceId, publication.id);
        const ids = ["101", "202"];
        const results = yield* Effect.forEach(
          ids,
          (id) =>
            service
              .reconcile(f.auth, f.workspaceId, article.id, publication.id, id)
              .pipe(Effect.result),
          { concurrency: 2 }
        );
        const saved = (yield* service.get(f.auth, f.workspaceId, article.id))
          .publications[0]!;
        expect(saved.status).toBe("succeeded");
        expect(ids).toContain(saved.remoteId);
        results.forEach((result, index) => {
          expect(result).toMatchObject(
            ids[index] === saved.remoteId
              ? { success: { remoteId: saved.remoteId } }
              : { failure: { _tag: "ConflictError" } }
          );
        });
      })
    );
  });
  it("never resends an unknown outcome and reconciles only a matching provider post", async () => {
    const html =
      '<h2><strong>Heading</strong></h2>\n<p>A &lt;safe&gt; article<a href="https://example.com/story">Read more</a></p>';
    const h = harness((request) =>
      request.method === "POST"
        ? Effect.fail(
            new WordPressRequestError({
              message: "Response lost",
              outcome: "unknown",
            })
          )
        : Effect.succeed({
            id: 101,
            link: "https://example.com/blog/story",
            title: {
              raw: "First selected title",
              rendered: "First selected title",
            },
            content: { raw: html, rendered: html },
            excerpt: { raw: "An article summary" },
            status: "publish",
            author: 7,
            date: "2026-12-08T00:00:00",
            _links: {},
          })
    );
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const article = yield* articles.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        const publication = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        yield* articles.executePublication(f.workspaceId, publication.id);
        yield* articles.executePublication(f.workspaceId, publication.id);
        expect(
          h.requests.filter((request) => request.method === "POST")
        ).toHaveLength(1);
        expect(
          (yield* articles
            .retry(f.auth, f.workspaceId, article.id, publication.id)
            .pipe(Effect.flip))._tag
        ).toBe("ConflictError");
        expect(
          (yield* articles
            .publish(
              f.auth,
              f.workspaceId,
              article.id,
              command(f.connection.id)
            )
            .pipe(Effect.flip))._tag
        ).toBe("ConflictError");
        expect(
          (yield* articles
            .reconcile(f.auth, f.workspaceId, article.id, publication.id, "202")
            .pipe(Effect.flip))._tag
        ).toBe("ConflictError");
        expect(
          yield* articles.reconcile(
            f.auth,
            f.workspaceId,
            article.id,
            publication.id,
            "101"
          )
        ).toMatchObject({ status: "succeeded", remoteId: "101" });
        expect(
          h.requests.filter((request) => request.method === "POST")
        ).toHaveLength(1);
      })
    );
  });

  it("allows a fresh selection after cancellation or a confirmed failure, with one scoped idempotent enqueue", async () => {
    const h = harness(() =>
      Effect.fail(
        new WordPressRequestError({
          message: "Permission denied",
          outcome: "rejected",
        })
      )
    );
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const article = yield* articles.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        const request = command(f.connection.id);
        const first = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          request
        );
        const retry = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          request
        );
        expect(retry.id).toBe(first.id);
        expect(
          (yield* articles
            .publish(f.auth, f.workspaceId, article.id, {
              ...request,
              options: { status: "draft" },
            })
            .pipe(Effect.flip))._tag
        ).toBe("ConflictError");
        yield* articles.cancel(f.auth, f.workspaceId, article.id, first.id);
        yield* articles.executePublication(f.workspaceId, first.id);
        expect(h.requests.filter((r) => r.method === "POST")).toHaveLength(0);
        const next = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        yield* articles.executePublication(f.workspaceId, next.id);
        expect(
          (yield* articles.get(
            f.auth,
            f.workspaceId,
            article.id
          )).publications.find((p) => p.id === next.id)?.status
        ).toBe("failed");
        const third = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        expect(third.id).not.toBe(next.id);
        expect(
          (yield* articles
            .retry(f.auth, f.workspaceId, article.id, next.id)
            .pipe(Effect.flip))._tag
        ).toBe("ConflictError");
      })
    );
    expect(
      h.prepared.filter(
        (intent) => intent.job?.payload._tag === "PublishArticle"
      )
    ).toHaveLength(3);
  });

  it.each([
    "changed",
    "denied",
    "other identity",
    "matching",
    "revoked",
  ] as const)("preserves the WordPress ID without repeating a write after a %s verification read", async (scenario) => {
    let afterWrite: Effect.Effect<void> = Effect.void;
    const h = harness((request) => {
      if (request.method === "POST") {
        return afterWrite.pipe(
          Effect.andThen(Effect.succeed({ id: 101, status: "publish" }))
        );
      }
      if (scenario === "denied") {
        return Effect.fail(
          new WordPressRequestError({
            message: "No read access",
            outcome: "rejected",
          })
        );
      }
      return Effect.succeed({
        id: scenario === "other identity" ? 202 : 101,
        status: "publish",
        link: "https://example.com/story",
        title: { raw: "First selected title" },
        content: {
          raw:
            scenario === "changed"
              ? "<p>Different</p>"
              : '<h2><strong>Heading</strong></h2>\n<p>A &lt;safe&gt; article<a href="https://example.com/story">Read more</a></p>',
        },
        excerpt: { raw: "An article summary" },
      });
    });
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const article = yield* createArticle(f.auth, f.workspaceId);
        const publication = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        if (scenario === "revoked") {
          afterWrite = articles
            .disconnect(f.auth, f.workspaceId, f.connection.id)
            .pipe(Effect.asVoid, Effect.orDie);
        }
        yield* articles.executePublication(f.workspaceId, publication.id);
        yield* articles.executePublication(f.workspaceId, publication.id);
        expect(
          (yield* articles.get(f.auth, f.workspaceId, article.id))
            .publications[0]
        ).toMatchObject({
          status: scenario === "matching" ? "succeeded" : "unknown",
          remoteId: "101",
        });
        expect(
          h.requests
            .filter((r) => r.path.startsWith("posts"))
            .map((r) => r.path)
        ).toEqual(
          scenario === "revoked"
            ? ["posts"]
            : ["posts", "posts/101?context=edit"]
        );
      })
    );
  });

  it("retries only a confirmed failed operation using its original snapshot", async () => {
    let rejected = true;
    const h = harness(() =>
      rejected
        ? Effect.fail(
            new WordPressRequestError({
              message: "Permission denied",
              outcome: "rejected",
            })
          )
        : Effect.succeed({ id: 101, status: "publish" })
    );
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const article = yield* articles.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        const publication = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        yield* articles.executePublication(f.workspaceId, publication.id);
        yield* articles.save(f.auth, f.workspaceId, article.id, {
          expectedVersion: 1,
          content: content("Unselected changes"),
        });
        rejected = false;
        expect(
          (yield* articles.retry(
            f.auth,
            f.workspaceId,
            article.id,
            publication.id
          )).revisionNumber
        ).toBe(1);
        yield* articles.executePublication(f.workspaceId, publication.id);
        expect(
          (
            h.requests.filter((request) => request.method === "POST")[1]!
              .body as { title: string }
          ).title
        ).toBe("First selected title");
      })
    );
  });

  it("stops before network when actor access is revoked and rejects cross-workspace destinations/assets", async () => {
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const sql = yield* SqlClient.SqlClient;
        const article = yield* articles.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        expect(
          (yield* articles
            .publish(
              f.strangerAuth,
              f.strangerWorkspaceId,
              article.id,
              command(f.connection.id)
            )
            .pipe(Effect.flip))._tag
        ).toBe("NotFoundError");
        const strangerArticle = yield* articles.create(
          f.strangerAuth,
          f.strangerWorkspaceId,
          { content: content(), idempotencyKey: crypto.randomUUID() }
        );
        expect(
          (yield* articles
            .publish(
              f.strangerAuth,
              f.strangerWorkspaceId,
              strangerArticle.id,
              command(f.connection.id)
            )
            .pipe(Effect.flip))._tag
        ).toBe("NotFoundError");
        const withForeignImage = {
          ...content(),
          document: {
            version: 1 as const,
            blocks: [
              { type: "image" as const, media: { id: makeId(MediaId) } },
            ],
          },
        };
        expect(
          (yield* articles
            .save(f.auth, f.workspaceId, article.id, {
              expectedVersion: 1,
              content: withForeignImage,
            })
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
        const publication = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        yield* sql`UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = ${f.workspaceId} AND user_id = ${f.auth.userId}`;
        yield* articles.executePublication(f.workspaceId, publication.id);
        expect(
          (yield* articles.get(f.auth, f.workspaceId, article.id))
            .publications[0]!.status
        ).toBe("failed");
        expect(
          (yield* articles
            .save(f.auth, f.workspaceId, article.id, {
              expectedVersion: 1,
              content: content("Denied"),
            })
            .pipe(Effect.flip))._tag
        ).toBe("ForbiddenError");
        expect(
          h.requests.filter((request) => request.method === "POST")
        ).toHaveLength(0);
      })
    );
  });

  it("keeps a fresh CMS claim running on redelivery and expires it without a second write", async () => {
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const sql = yield* SqlClient.SqlClient;
        const article = yield* articles.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        const publication = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        const [claim] = yield* sql<{
          expires: Date;
        }>`UPDATE article_publications SET status='running', updated_at=now()-interval '30 seconds' WHERE id=${publication.id} RETURNING updated_at+interval '2 minutes' AS expires`;
        const run = () =>
          articles.executePublication(f.workspaceId, publication.id);
        expect(yield* run()).toBe(claim.expires.getTime());
        expect(
          (yield* articles.get(f.auth, f.workspaceId, article.id))
            .publications[0]?.status
        ).toBe("running");
        yield* sql`UPDATE article_publications SET updated_at=now()-interval '3 minutes' WHERE id=${publication.id}`;
        expect(yield* run()).toBeNull();
        const [row] =
          yield* sql`SELECT status FROM article_publications WHERE id=${publication.id}`;
        expect(row.status).toBe("unknown");
        expect(h.requests.filter((r) => r.method === "POST")).toHaveLength(0);
      })
    );
  });

  it("recovers stale running claims as unknown and preserves a mismatched remote status receipt", async () => {
    const h = harness(() =>
      Effect.succeed({
        id: 101,
        status: "draft",
        link: "https://example.com/blog/story",
      })
    );
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const sql = yield* SqlClient.SqlClient;
        const article = yield* articles.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        const publication = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        yield* sql`UPDATE article_publications SET status = 'running', updated_at = now() - interval '3 minutes' WHERE id = ${publication.id}`;
        expect(
          (yield* articles.get(f.auth, f.workspaceId, article.id))
            .publications[0]!.status
        ).toBe("unknown");
        yield* articles.executePublication(f.workspaceId, publication.id);
        expect(
          h.requests.filter((request) => request.method === "POST")
        ).toHaveLength(0);
        const other = yield* articles.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        const mismatched = yield* articles.publish(
          f.auth,
          f.workspaceId,
          other.id,
          command(f.connection.id)
        );
        yield* articles.executePublication(f.workspaceId, mismatched.id);
        expect(
          (yield* articles.get(f.auth, f.workspaceId, other.id)).publications[0]
        ).toMatchObject({ status: "unknown", remoteId: "101" });
      })
    );
  });

  it("recovers a lost schedule receipt after its due time without accepting a new past schedule", async () => {
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const draft = yield* articles.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        const due = Date.now() + 3_600_000;
        const input = command(f.connection.id, {
          scheduledAt: new Date(due).toISOString(),
        });
        const publish = (value: typeof input) =>
          articles.publish(f.auth, f.workspaceId, draft.id, value);
        const saved = yield* publish(input);
        yield* Effect.gen(function* () {
          yield* TestClock.setTime(due + 1);
          expect(yield* publish(input)).toEqual(saved);
          expect(
            (yield* publish({ ...input, expectedVersion: 2 }).pipe(Effect.flip))
              ._tag
          ).toBe("ConflictError");
          expect(
            (yield* publish({
              ...input,
              idempotencyKey: crypto.randomUUID(),
            }).pipe(Effect.flip))._tag
          ).toBe("ValidationError");
        }).pipe(Effect.provide(TestClock.layer()));
        expect(
          (yield* articles.get(f.auth, f.workspaceId, draft.id)).publications
        ).toHaveLength(1);
        expect(
          h.requests.filter((request) => request.method === "POST")
        ).toHaveLength(0);
      })
    );
  });

  it("waits for the scheduled time and deduplicates concurrent worker claims", async () => {
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const article = yield* articles.create(f.auth, f.workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        const scheduledAt = new Date(Date.now() + 3_600_000).toISOString();
        const future = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id, { scheduledAt })
        );
        expect(
          yield* articles.executePublication(f.workspaceId, future.id)
        ).toBe(new Date(scheduledAt).getTime());
        expect(
          h.requests.filter((request) => request.method === "POST")
        ).toHaveLength(0);
        yield* articles.cancel(f.auth, f.workspaceId, article.id, future.id);
        const immediate = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(f.connection.id)
        );
        yield* Effect.all(
          [
            articles.executePublication(f.workspaceId, immediate.id),
            articles.executePublication(f.workspaceId, immediate.id),
          ],
          { concurrency: "unbounded" }
        );
        expect(
          h.requests.filter((request) => request.method === "POST")
        ).toHaveLength(1);
        expect(
          (yield* articles.get(
            f.auth,
            f.workspaceId,
            article.id
          )).publications.find((p) => p.id === immediate.id)?.status
        ).toBe("succeeded");
      })
    );
  });

  it("does not consume a Shopify state or exchange it at WordPress.com", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({}));
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const start = yield* articles.beginAuthorization(
          f.auth,
          f.workspaceId,
          "shopify",
          { shop: "store" }
        );
        const state = new URL(start.url).searchParams.get("state")!;
        const error = yield* articles
          .completeWordPressCom(f.auth, f.workspaceId, {
            state,
            code: "example",
          })
          .pipe(Effect.flip);
        expect(error._tag).toBe("ValidationError");
        expect(fetchMock).not.toHaveBeenCalled();
        const sql = yield* SqlClient.SqlClient;
        const rows =
          yield* sql`SELECT 1 FROM cms_oauth_states WHERE workspace_id=${f.workspaceId} AND provider='shopify' AND consumed_at IS NULL`;
        expect(rows).toHaveLength(1);
      })
    );
  });

  it("keeps the connected WordPress site when a reconnect returns incomplete grants or an invalid identity", async () => {
    const success = {
      access_token: "fixture",
      blog_id: "42",
      blog_url: "https://example.com/",
      token_type: "Bearer",
      scope: "users posts media",
    };
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(success));
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const connect = Effect.fnUntraced(function* () {
          const start = yield* articles.beginWordPressCom(
            f.auth,
            f.workspaceId
          );
          return yield* articles.completeWordPressCom(f.auth, f.workspaceId, {
            state: new URL(start.url).searchParams.get("state")!,
            code: "test-code",
          });
        });
        const connected = yield* connect();
        const sql = yield* SqlClient.SqlClient;
        const read = sql`SELECT id, site_id, encrypted_credentials FROM cms_connections WHERE workspace_id = ${f.workspaceId} AND provider='wordpress_com'`;
        const before = yield* read;
        expect(before).toMatchObject([{ id: connected.id, siteId: "42" }]);
        for (const override of [
          { scope: "posts users" },
          { scope: "media users" },
          { scope: "media posts" },
          { scope: undefined },
          { access_token: " " },
          { blog_id: 0 },
          { blog_id: "../site" },
          { token_type: "basic" },
        ]) {
          fetchMock.mockResolvedValueOnce(
            Response.json({ ...success, ...override })
          );
          const error = yield* connect().pipe(Effect.flip);
          expect(["ValidationError", "ProviderUnavailableError"]).toContain(
            error._tag
          );
        }
        expect(
          h.requests.filter((request) => request.siteId !== null)
        ).toHaveLength(1);
        expect(yield* read).toEqual(before);
      })
    );
  });

  it("binds and consumes OAuth state once, accepts real response fields and preserves the connected identity", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        access_token: "oauth-secret",
        blog_id: 42,
        blog_url: "https://example.com/",
        token_type: "bearer",
        scope: "posts media users",
      })
    );
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const articles = yield* ArticleService;
        const start = yield* articles.beginWordPressCom(f.auth, f.workspaceId);
        const url = new URL(start.url);
        expect(url.origin).toBe("https://public-api.wordpress.com");
        expect(url.searchParams.get("scope")).toContain("users");
        const state = url.searchParams.get("state")!;
        expect(
          (yield* articles
            .completeWordPressCom(f.strangerAuth, f.strangerWorkspaceId, {
              state,
              code: "test-code",
            })
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
        const connected = yield* articles.completeWordPressCom(
          f.auth,
          f.workspaceId,
          { state, code: "test-code" }
        );
        expect(connected.provider).toBe("wordpress_com");
        expect(
          (yield* articles
            .completeWordPressCom(f.auth, f.workspaceId, {
              state,
              code: "test-code",
            })
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const sql = yield* SqlClient.SqlClient;
        const tokens = yield* sql<{
          encryptedCredentials: string;
        }>`SELECT encrypted_credentials FROM cms_connections WHERE id = ${connected.id}`;
        expect(tokens[0]!.encryptedCredentials).not.toContain("oauth-secret");
      })
    );
  });
});

const shopifyCallback = (state: string, shop = "store.myshopify.com") => {
  const params = new URLSearchParams({
    code: "shopify-code",
    host: "YWRtaW4uc2hvcGlmeS5jb20",
    shop,
    state,
    timestamp: "1765300000",
  });
  const message = new URLSearchParams(
    [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
  ).toString();
  params.set(
    "hmac",
    createHmac("sha256", testApps.shopify.clientSecret)
      .update(message)
      .digest("hex")
  );
  return params.toString();
};
const wixInstance = "6d4b1b1c-1d8f-4b6a-9a50-1c2c7a7e0a11";
const wixDraft = "894a58a2-dc75-422d-9ca6-00a489750dfd";
const wixPost = "6f4d3a1e-dec6-4818-b8b0-9fb62862aa5b";
const wixMemberId = "2e1d64d0-1111-4b2c-8f7c-6a6b0c9d0e11";
const wixCallback = (state: string, instance = wixInstance) => {
  const data = Buffer.from(JSON.stringify({ instanceId: instance })).toString(
    "base64url"
  );
  const signature = createHmac("sha256", testApps.wix.appSecret)
    .update(data)
    .digest("base64url");
  return new URLSearchParams({
    appId: testApps.wix.appId,
    instanceId: instance,
    signedInstance: `${signature}.${data}`,
    state,
  }).toString();
};
const ok = (value: unknown) => Effect.succeed(value);
const lost = () =>
  Effect.fail(
    new CmsRequestError({
      message: "The Wix request did not return a confirmed outcome",
      outcome: "unknown",
    })
  );
const owner = Effect.gen(function* () {
  const identity = yield* IdentityService;
  const user = yield* identity.resolve({ sub: crypto.randomUUID() });
  const stranger = yield* identity.resolve({ sub: crypto.randomUUID() });
  return {
    auth: session(user.user.id),
    workspaceId: user.personalWorkspace!.id,
    strangerAuth: session(stranger.user.id),
    strangerWorkspaceId: stranger.personalWorkspace!.id,
  };
});
const createArticle = (
  auth: AuthContext,
  workspaceId: string,
  value = content()
) =>
  Effect.gen(function* () {
    return yield* (yield* ArticleService).create(auth, workspaceId, {
      content: value,
      idempotencyKey: crypto.randomUUID(),
    });
  });
const storedCredential = (connectionId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      encryptedCredentials: string;
    }>`SELECT encrypted_credentials FROM cms_connections WHERE id = ${connectionId}`;
    return rows[0]!.encryptedCredentials;
  });

describe("Shopify, Wix and Webflow article destinations", () => {
  it("installs a Shopify store with a verified signed callback, requires blog setup and rotates an expiring token once", async () => {
    let refreshes = 0;
    let creates = 0;
    const h = harness(undefined, "self_hosted", false, (input) => {
      if (input.url.endsWith("/admin/oauth/access_token")) {
        if (input.form?.grant_type === "refresh_token") {
          refreshes += 1;
          expect(input.form.refresh_token).toBe("shprt-first");
          return ok({
            access_token: "shpat-rotated",
            scope: "write_content",
            expires_in: 3600,
            refresh_token: "shprt-second",
          });
        }
        return ok({
          access_token: "shpat-first",
          scope: "write_content",
          expires_in: 1,
          refresh_token: "shprt-first",
          refresh_token_expires_in: 7_776_000,
        });
      }
      const query = String((input.json as { query?: string }).query ?? "");
      if (query.includes("DeluluShop")) {
        return ok({
          data: {
            shop: {
              name: "Example Store",
              primaryDomain: { url: "https://shop.example.com" },
            },
          },
        });
      }
      if (query.includes("DeluluBlogs")) {
        return ok({
          data: {
            blogs: { nodes: [{ id: "gid://shopify/Blog/7", title: "News" }] },
          },
        });
      }
      if (query.includes("DeluluBlog(")) {
        const id = (input.json as { variables: { id: string } }).variables.id;
        return ok({
          data: {
            blog: id === "gid://shopify/Blog/7" ? { id, title: "News" } : null,
          },
        });
      }
      if (query.includes("query DeluluArticle(")) {
        return ok({
          data: {
            article: {
              id: "gid://shopify/Article/42",
              title: "First selected title",
              body: '<h2><strong>Heading</strong></h2>\n<p>A &lt;safe&gt; article<a href="https://example.com/story">Read more</a></p>',
              summary: "<p>An article summary</p>",
              author: { name: "Editorial" },
              isPublished: true,
              handle: "first-selected-title",
              blog: { id: "gid://shopify/Blog/7", handle: "news" },
            },
          },
        });
      }
      if (query.includes("articleCreate")) {
        creates += 1;
        expect(input.headers?.["x-shopify-access-token"]).toBe("shpat-rotated");
        return ok({
          data: {
            articleCreate: {
              article: {
                id: "gid://shopify/Article/42",
                title: "First selected title",
                body: "<p>x</p>",
                author: { name: "Editorial" },
                summary: "<p>An article summary</p>",
                isPublished: true,
                handle: "first-selected-title",
                blog: { id: "gid://shopify/Blog/7", handle: "news" },
              },
              userErrors: [],
            },
          },
        });
      }
      return Effect.die(`Unexpected Shopify request ${query}`);
    });
    await h.run(
      Effect.gen(function* () {
        const f = yield* owner;
        const articles = yield* ArticleService;
        expect(
          (yield* articles
            .beginAuthorization(f.auth, f.workspaceId, "shopify", {
              shop: "https://evil.example.com",
            })
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
        const start = new URL(
          (yield* articles.beginAuthorization(
            f.auth,
            f.workspaceId,
            "shopify",
            {
              shop: "store",
            }
          )).url
        );
        expect(start.origin).toBe("https://store.myshopify.com");
        const state = start.searchParams.get("state")!;
        const tampered = new URLSearchParams(shopifyCallback(state));
        tampered.set("code", "other-code");
        expect(
          (yield* articles
            .completeAuthorization(f.auth, f.workspaceId, "shopify", {
              query: tampered.toString(),
            })
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
        // A failed verification consumed the state; a fresh request is required.
        const retry = new URL(
          (yield* articles.beginAuthorization(
            f.auth,
            f.workspaceId,
            "shopify",
            {
              shop: "store.myshopify.com",
            }
          )).url
        ).searchParams.get("state")!;
        expect(
          (yield* articles
            .completeAuthorization(
              f.strangerAuth,
              f.strangerWorkspaceId,
              "shopify",
              {
                query: shopifyCallback(retry),
              }
            )
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
        expect(
          (yield* articles
            .completeAuthorization(f.auth, f.workspaceId, "wix", {
              query: shopifyCallback(retry),
            })
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
        const { connection } = yield* articles.completeAuthorization(
          f.auth,
          f.workspaceId,
          "shopify",
          { query: shopifyCallback(retry) }
        );
        expect(connection).toMatchObject({
          provider: "shopify",
          name: "Example Store",
          siteUrl: "https://shop.example.com/",
          canPublish: true,
          ready: false,
          destination: null,
        });
        expect(
          (yield* articles
            .completeAuthorization(f.auth, f.workspaceId, "shopify", {
              query: shopifyCallback(retry),
            })
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
        const stored = yield* storedCredential(connection!.id);
        expect(stored).not.toContain("shpat-first");
        expect(stored).not.toContain("shprt-first");
        const article = yield* createArticle(f.auth, f.workspaceId);
        const options = {
          provider: "shopify" as const,
          status: "published" as const,
        };
        expect(
          (yield* articles
            .publish(
              f.auth,
              f.workspaceId,
              article.id,
              command(connection!.id, { options })
            )
            .pipe(Effect.flip)).message
        ).toContain("Finish setting up");
        expect(
          (yield* articles
            .publish(f.auth, f.workspaceId, article.id, command(connection!.id))
            .pipe(Effect.flip)).message
        ).toContain("Shopify publication options");
        expect(
          yield* articles.destinationChoices(
            f.auth,
            f.workspaceId,
            connection!.id,
            {}
          )
        ).toEqual({
          provider: "shopify",
          blogs: [{ id: "gid://shopify/Blog/7", name: "News" }],
        });
        expect(refreshes).toBe(1);
        expect(
          (yield* articles
            .configureDestination(f.auth, f.workspaceId, connection!.id, {
              provider: "shopify",
              blogId: "gid://shopify/Blog/999",
              authorName: "Editorial",
            })
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
        expect(
          (yield* articles
            .configureDestination(
              f.strangerAuth,
              f.strangerWorkspaceId,
              connection!.id,
              {
                provider: "shopify",
                blogId: "gid://shopify/Blog/7",
                authorName: "Editorial",
              }
            )
            .pipe(Effect.flip))._tag
        ).toBe("NotFoundError");
        const configured = yield* articles.configureDestination(
          f.auth,
          f.workspaceId,
          connection!.id,
          {
            provider: "shopify",
            blogId: "gid://shopify/Blog/7",
            authorName: "Editorial",
          }
        );
        expect(configured).toMatchObject({
          ready: true,
          destination: "News · Editorial",
        });
        const publication = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(connection!.id, { options })
        );
        const selectAuthor = (authorName: string) =>
          articles.configureDestination(f.auth, f.workspaceId, connection!.id, {
            provider: "shopify",
            blogId: "gid://shopify/Blog/7",
            authorName,
          });
        expect((yield* selectAuthor("Editorial")).ready).toBe(true);
        expect((yield* selectAuthor("Other").pipe(Effect.flip))._tag).toBe(
          "ConflictError"
        );
        yield* articles.executePublication(f.workspaceId, publication.id);
        const uncertain = (yield* articles.get(
          f.auth,
          f.workspaceId,
          article.id
        )).publications[0]!;
        expect(uncertain).toMatchObject({
          status: "unknown",
          error: expect.stringContaining("content"),
          remoteId: "gid://shopify/Article/42",
        });
        yield* articles.executePublication(f.workspaceId, publication.id);
        expect(creates).toBe(1);
        const done = yield* articles.reconcile(
          f.auth,
          f.workspaceId,
          article.id,
          publication.id,
          "42"
        );
        expect(done).toMatchObject({
          status: "succeeded",
          remoteId: "gid://shopify/Article/42",
          remoteUrl: "https://shop.example.com/blogs/news/first-selected-title",
          options,
        });
        expect(refreshes).toBe(1);
        expect(yield* storedCredential(connection!.id)).not.toContain(
          "shpat-rotated"
        );
      })
    );
  });

  const wixCases = ["lost reply", "changed draft"] as const;
  it.each(wixCases)("recovers a Wix publish after a %s", async (scenario) => {
    const categoryId = crypto.randomUUID();
    const tagId = crypto.randomUUID();
    const terms =
      scenario === "changed draft"
        ? { categoryIds: [categoryId], tagIds: [tagId] }
        : {};
    let dropTag = false;
    let beforeTokenResponse: Effect.Effect<void> = Effect.void;
    let beforeDraftResponse: Effect.Effect<void> = Effect.void;
    let lateDraft = crypto.randomUUID();
    let creates = 0;
    let changedLink = true;
    let hasUnpublishedChanges: boolean | undefined = false;
    let publishAttempt = 0;
    const h = harness(undefined, "self_hosted", false, (input) => {
      if (input.url.endsWith("/oauth2/token")) {
        expect(input.json).toMatchObject({ instance_id: wixInstance });
        return beforeTokenResponse.pipe(
          Effect.andThen(ok({ access_token: "wix-access-token" }))
        );
      }
      if (input.url.endsWith("/apps/v1/instance")) {
        return ok({
          instance: { instanceId: wixInstance },
          site: {
            siteId: "wix-site-1",
            siteDisplayName: "Wix Journal",
            url: "https://example.wixsite.com/journal",
          },
        });
      }
      if (input.url.includes("/members/v1/members/query")) {
        return ok({
          members: [{ id: wixMemberId, profile: { nickname: "Ada" } }],
        });
      }
      if (input.url.includes(`/members/v1/members/${wixMemberId}`)) {
        return ok({
          member: { id: wixMemberId, profile: { nickname: "Ada" } },
        });
      }
      if (input.url.endsWith("/blog/v3/categories/query")) {
        if (!("filter" in (input.json as { query: object }).query)) {
          expect(input.json).toEqual({
            query: {
              paging: { offset: 50, limit: 50 },
              sort: [
                { fieldName: "label", order: "ASC" },
                { fieldName: "id", order: "ASC" },
              ],
            },
          });
          return ok({
            categories: [{ id: categoryId, label: "Art" }],
            pagingMetadata: { offset: 50, total: 52, count: 1 },
          });
        }
        expect(input.json).toMatchObject({
          query: { filter: { id: { $in: [categoryId] } } },
        });
        return ok({ categories: [{ id: categoryId }] });
      }
      if (input.url.endsWith("/blog/v3/tags/query")) {
        expect(input.json).toMatchObject({
          query: { filter: { id: { $in: [tagId] } } },
        });
        return ok({ tags: [{ id: tagId }] });
      }
      if (
        input.url.endsWith("/blog/v3/draft-posts") &&
        input.method === "POST"
      ) {
        expect(input.json).toMatchObject({ draftPost: terms });
        creates += 1;
        return beforeDraftResponse.pipe(
          Effect.andThen(
            ok({
              draftPost: {
                id: creates === 1 ? wixDraft : lateDraft,
                status: "UNPUBLISHED",
                url: {
                  base: "https://example.wixsite.com/journal",
                  path: "/post/x",
                },
              },
            })
          )
        );
      }
      if (input.url.endsWith(`/draft-posts/${lateDraft}/publish`)) {
        return ok({ postId: wixPost });
      }
      if (input.url.endsWith(`/draft-posts/${wixDraft}/publish`)) {
        publishAttempt += 1;
        return publishAttempt === 1
          ? Effect.fail(
              new CmsRequestError({
                message: "Wix rejected",
                outcome: "rejected",
              })
            )
          : publishAttempt === 2 && scenario === "lost reply"
            ? lost()
            : ok({ postId: wixPost });
      }
      if (input.url.includes(`/draft-posts/${wixDraft}?fieldsets`)) {
        return ok({
          draftPost: {
            id: wixDraft,
            ...terms,
            ...(dropTag ? { tagIds: [] } : {}),
            title: "First selected title",
            hasUnpublishedChanges,
            status: publishAttempt < 2 ? "UNPUBLISHED" : "PUBLISHED",
            url: {
              base: "https://example.wixsite.com/journal",
              path: "/post/x",
            },
            memberId: wixMemberId,
            excerpt: "An article summary",
            richContent: {
              nodes: [
                {
                  type: "HEADING",
                  headingData: { level: 2 },
                  nodes: [
                    {
                      type: "TEXT",
                      textData: {
                        text: "Heading",
                        decorations: [{ type: "BOLD", fontWeightValue: 700 }],
                      },
                    },
                  ],
                },
                {
                  type: "PARAGRAPH",
                  nodes: [
                    { type: "TEXT", textData: { text: "A <safe> article" } },
                    {
                      type: "TEXT",
                      textData: {
                        text: "Read more",
                        decorations: [
                          {
                            type: "LINK",
                            linkData: {
                              link: {
                                target: "BLANK",
                                url:
                                  changedLink && publishAttempt >= 2
                                    ? "https://wrong.example"
                                    : "https://example.com/story",
                              },
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          },
        });
      }
      return Effect.die(`Unexpected Wix request ${input.method} ${input.url}`);
    });
    await h.run(
      Effect.gen(function* () {
        const f = yield* owner;
        const articles = yield* ArticleService;
        const install = new URL(
          (yield* articles.beginAuthorization(f.auth, f.workspaceId, "wix", {}))
            .url
        );
        const state = new URL(
          install.searchParams.get("postInstallationUrl")!
        ).searchParams.get("state")!;
        const forged = new URLSearchParams(wixCallback(state));
        forged.set("instanceId", wixDraft);
        expect(
          (yield* articles
            .completeAuthorization(f.auth, f.workspaceId, "wix", {
              query: forged.toString(),
            })
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
        const fresh = new URL(
          new URL(
            (yield* articles.beginAuthorization(
              f.auth,
              f.workspaceId,
              "wix",
              {}
            )).url
          ).searchParams.get("postInstallationUrl")!
        ).searchParams.get("state")!;
        const { connection } = yield* articles.completeAuthorization(
          f.auth,
          f.workspaceId,
          "wix",
          { query: wixCallback(fresh) }
        );
        expect(connection).toMatchObject({
          provider: "wix",
          name: "Wix Journal",
          ready: false,
        });
        expect(
          yield* articles.destinationChoices(
            f.auth,
            f.workspaceId,
            connection!.id,
            {}
          )
        ).toEqual({
          provider: "wix",
          members: [{ id: wixMemberId, name: "Ada" }],
        });
        const lookup = () =>
          articles.destinationChoices(f.auth, f.workspaceId, connection!.id, {
            wixTerms: "categories",
            offset: 50,
          });
        expect(yield* lookup()).toEqual({
          provider: "wix",
          members: [],
          terms: {
            kind: "categories",
            items: [{ id: categoryId, name: "Art" }],
            offset: 50,
            nextOffset: 51,
          },
        });
        expect(
          (yield* articles
            .destinationChoices(f.auth, f.workspaceId, connection!.id, {
              offset: 50,
            })
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
        yield* articles.configureDestination(
          f.auth,
          f.workspaceId,
          connection!.id,
          {
            provider: "wix",
            memberId: wixMemberId,
          }
        );
        const inline = yield* createArticle(f.auth, f.workspaceId, {
          ...content(),
          document: {
            version: 1,
            blocks: [
              {
                type: "paragraph",
                children: [{ type: "text", text: "x", marks: ["code"] }],
              },
            ],
          },
        });
        const options = {
          provider: "wix" as const,
          ...terms,
          status: "published" as const,
        };
        expect(
          (yield* articles
            .publish(
              f.auth,
              f.workspaceId,
              inline.id,
              command(connection!.id, { options })
            )
            .pipe(Effect.flip)).message
        ).toContain("inline code");
        const article = yield* createArticle(f.auth, f.workspaceId);
        const publication = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(connection!.id, { options })
        );
        yield* articles.executePublication(f.workspaceId, publication.id);
        let current = (yield* articles.get(f.auth, f.workspaceId, article.id))
          .publications[0]!;
        expect(current).toMatchObject({
          status: "failed",
          options,
          remoteId: wixDraft,
          remoteLiveId: null,
        });
        expect(current.error).toContain("same draft");
        yield* articles.retry(
          f.auth,
          f.workspaceId,
          article.id,
          publication.id
        );
        yield* articles.executePublication(f.workspaceId, publication.id);
        current = (yield* articles.get(f.auth, f.workspaceId, article.id))
          .publications[0]!;
        expect(current).toMatchObject({
          status: "unknown",
          remoteId: wixDraft,
          remoteLiveId: scenario === "lost reply" ? null : wixPost,
          remoteUrl: null,
        });
        expect(creates).toBe(1);
        // Unknown outcomes are never resent; reconciliation reads the draft post.
        yield* articles.executePublication(f.workspaceId, publication.id);
        expect(publishAttempt).toBe(2);
        expect(
          (yield* articles
            .reconcile(f.auth, f.workspaceId, article.id, publication.id, "123")
            .pipe(Effect.flip)).message
        ).toContain("Wix draft post ID");
        expect(
          (yield* articles
            .reconcile(
              f.auth,
              f.workspaceId,
              article.id,
              publication.id,
              wixDraft
            )
            .pipe(Effect.flip))._tag
        ).toBe("ConflictError");
        changedLink = false;
        for (hasUnpublishedChanges of [true, undefined]) {
          expect(
            (yield* articles
              .reconcile(
                f.auth,
                f.workspaceId,
                article.id,
                publication.id,
                wixDraft
              )
              .pipe(Effect.flip))._tag
          ).toBe("ConflictError");
          yield* articles.executePublication(f.workspaceId, publication.id);
          expect(publishAttempt).toBe(2);
        }
        hasUnpublishedChanges = false;
        if (scenario === "changed draft") {
          dropTag = true;
          expect(
            (yield* articles
              .reconcile(
                f.auth,
                f.workspaceId,
                article.id,
                publication.id,
                wixDraft
              )
              .pipe(Effect.flip))._tag
          ).toBe("ConflictError");
          dropTag = false;
        }
        const reconciled = yield* articles.reconcile(
          f.auth,
          f.workspaceId,
          article.id,
          publication.id,
          wixDraft.toUpperCase()
        );
        expect(reconciled).toMatchObject({
          status: "succeeded",
          options,
          remoteId: wixDraft,
          remoteLiveId: scenario === "lost reply" ? null : wixPost,
          remoteUrl: "https://example.wixsite.com/journal/post/x",
        });
        expect(creates).toBe(1);
        // A reader may have expired the claim or an operator may already
        // have reconciled the post by the time the draft response arrives.
        const sql = yield* SqlClient.SqlClient;
        for (const status of ["running", "unknown", "succeeded"] as const) {
          lateDraft = crypto.randomUUID();
          const reviewedId =
            status === "succeeded" ? crypto.randomUUID() : null;
          const other = yield* createArticle(f.auth, f.workspaceId);
          const late = yield* articles.publish(
            f.auth,
            f.workspaceId,
            other.id,
            command(connection!.id, { options })
          );
          beforeDraftResponse =
            sql`UPDATE article_publications SET status=${status},remote_id=${reviewedId},updated_at=now()-interval '3 minutes' WHERE id=${late.id}`.pipe(
              Effect.asVoid,
              Effect.orDie
            );
          yield* articles.executePublication(f.workspaceId, late.id);
          yield* articles.executePublication(f.workspaceId, late.id);
          expect(
            (yield* articles.get(f.auth, f.workspaceId, other.id))
              .publications[0]
          ).toMatchObject({
            status: reviewedId ? "succeeded" : "unknown",
            remoteId: reviewedId ?? lateDraft,
            remoteLiveId: null,
          });
          expect(
            h.cmsRequests.some((request) =>
              request.url.endsWith(`/draft-posts/${lateDraft}/publish`)
            )
          ).toBe(false);
        }
        expect(creates).toBe(4);
        // Reconnecting during token exchange invalidates the prepared grant.
        beforeDraftResponse = Effect.void;
        beforeTokenResponse =
          sql`UPDATE cms_connections SET connected_at=clock_timestamp() WHERE id=${connection!.id}`.pipe(
            Effect.asVoid,
            Effect.orDie
          );
        expect((yield* lookup().pipe(Effect.flip))._tag).toBe("ConflictError");
        const switched = yield* createArticle(f.auth, f.workspaceId);
        const first = yield* articles.publish(
          f.auth,
          f.workspaceId,
          switched.id,
          command(connection!.id, { options })
        );
        yield* articles.executePublication(f.workspaceId, first.id);
        expect(creates).toBe(4);
        expect(
          (yield* articles.get(f.auth, f.workspaceId, switched.id))
            .publications[0]
        ).toMatchObject({ status: "failed", remoteId: null });
        // Keep a confirmed draft but do not make it public after revocation.
        beforeTokenResponse = Effect.void;
        lateDraft = crypto.randomUUID();
        beforeDraftResponse = articles
          .disconnect(f.auth, f.workspaceId, connection!.id)
          .pipe(Effect.asVoid, Effect.orDie);
        const revoked = yield* createArticle(f.auth, f.workspaceId);
        const last = yield* articles.publish(
          f.auth,
          f.workspaceId,
          revoked.id,
          command(connection!.id, { options })
        );
        yield* articles.executePublication(f.workspaceId, last.id);
        yield* articles.executePublication(f.workspaceId, last.id);
        expect(creates).toBe(5);
        expect(
          h.cmsRequests.some((request) =>
            request.url.endsWith("/draft-posts/" + lateDraft + "/publish")
          )
        ).toBe(false);
        expect(
          (yield* articles.get(f.auth, f.workspaceId, revoked.id))
            .publications[0]
        ).toMatchObject({
          status: "failed",
          remoteId: lateDraft,
          remoteLiveId: null,
        });
      })
    );
  });

  it("selects one Webflow site from a multi-site grant, maps collection fields and protects existing item identities", async () => {
    const h = harness(undefined, "self_hosted", false, (input) => {
      if (input.url.endsWith("/oauth/access_token")) {
        return ok({ access_token: "webflow-token" });
      }
      if (input.url.endsWith("/v2/sites")) {
        return ok({
          sites: [
            { id: "site-a", displayName: "Marketing", shortName: "marketing" },
            { id: "site-b", displayName: "Docs", shortName: "docs" },
          ],
        });
      }
      if (input.url.endsWith("/v2/sites/site-b/collections")) {
        return ok({
          collections: [
            {
              id: "c0000000000000000000000a",
              displayName: "Posts",
              slug: "posts",
            },
            {
              id: "c0000000000000000000000b",
              displayName: "News",
              slug: "news",
            },
          ],
        });
      }
      if (
        input.url.includes("/v2/collections/c00000000000000000000") &&
        input.method === "GET" &&
        !input.url.includes("/items")
      ) {
        const id = input.url.split("/").pop();
        return ok({
          id,
          displayName: id?.endsWith("a") ? "Posts" : "News",
          slug: id?.endsWith("a") ? "posts" : "news",
          fields: [
            {
              slug: "name",
              displayName: "Name",
              type: "PlainText",
              isRequired: true,
            },
            {
              slug: "slug",
              displayName: "Slug",
              type: "PlainText",
              isRequired: true,
            },
            {
              slug: "body",
              displayName: "Body",
              type: "RichText",
              isRequired: true,
            },
            {
              slug: "teaser",
              displayName: "Teaser",
              type: "PlainText",
              isRequired: false,
            },
          ],
        });
      }
      if (input.url.includes("/items") && input.method === "POST") {
        expect(input.headers).toEqual({
          authorization: "Bearer webflow-token",
        });
        expect(input.json).toMatchObject({
          isDraft: true,
          fieldData: {
            name: "First selected title",
            slug: "first-selected-title",
            teaser: "An article summary",
          },
        });
        return ok({
          id: "580e64008c9a982ac9b8b754",
          isDraft: true,
          lastPublished: null,
          fieldData: (input.json as { fieldData: unknown }).fieldData,
        });
      }
      return Effect.die(
        `Unexpected Webflow request ${input.method} ${input.url}`
      );
    });
    await h.run(
      Effect.gen(function* () {
        const f = yield* owner;
        const articles = yield* ArticleService;
        const state = new URL(
          (yield* articles.beginAuthorization(
            f.auth,
            f.workspaceId,
            "webflow",
            {}
          )).url
        ).searchParams.get("state")!;
        const query = new URLSearchParams({
          code: "webflow-code",
          state,
        }).toString();
        const pending = yield* articles.completeAuthorization(
          f.auth,
          f.workspaceId,
          "webflow",
          { query }
        );
        expect(pending).toEqual({
          connection: null,
          sites: [
            { id: "site-a", name: "Marketing" },
            { id: "site-b", name: "Docs" },
          ],
        });
        const sql = yield* SqlClient.SqlClient;
        const grants = yield* sql<{
          encryptedGrant: string;
        }>`SELECT encrypted_grant FROM cms_oauth_states WHERE workspace_id = ${f.workspaceId} AND provider = 'webflow'`;
        expect(grants[0]!.encryptedGrant).not.toContain("webflow-token");
        expect(
          (yield* articles
            .completeAuthorization(f.auth, f.workspaceId, "webflow", {
              query,
              siteId: "site-z",
            })
            .pipe(Effect.flip))._tag
        ).toBe("ValidationError");
        // The grant is single-use even when the chosen site was invalid.
        const again = new URL(
          (yield* articles.beginAuthorization(
            f.auth,
            f.workspaceId,
            "webflow",
            {}
          )).url
        ).searchParams.get("state")!;
        const againQuery = new URLSearchParams({
          code: "c2",
          state: again,
        }).toString();
        yield* articles.completeAuthorization(
          f.auth,
          f.workspaceId,
          "webflow",
          {
            query: againQuery,
          }
        );
        const { connection } = yield* articles.completeAuthorization(
          f.auth,
          f.workspaceId,
          "webflow",
          {
            query: new URLSearchParams({ state: again }).toString(),
            siteId: "site-b",
          }
        );
        expect(connection).toMatchObject({
          provider: "webflow",
          name: "Docs",
          siteUrl: "https://docs.webflow.io/",
          ready: false,
        });
        expect(
          yield* articles.destinationChoices(
            f.auth,
            f.workspaceId,
            connection!.id,
            {
              collectionId: "c0000000000000000000000a",
            }
          )
        ).toMatchObject({
          provider: "webflow",
          collections: [
            { id: "c0000000000000000000000a", name: "Posts" },
            { id: "c0000000000000000000000b", name: "News" },
          ],
          fields: expect.arrayContaining([
            { slug: "body", name: "Body", type: "RichText", required: true },
          ]),
        });
        expect(
          (yield* articles
            .configureDestination(f.auth, f.workspaceId, connection!.id, {
              provider: "webflow",
              collectionId: "c0000000000000000000000a",
              bodyField: "teaser",
            })
            .pipe(Effect.flip)).message
        ).toContain("rich text");
        yield* articles.configureDestination(
          f.auth,
          f.workspaceId,
          connection!.id,
          {
            provider: "webflow",
            collectionId: "c0000000000000000000000a",
            bodyField: "body",
            summaryField: "teaser",
          }
        );
        const article = yield* createArticle(f.auth, f.workspaceId);
        const publication = yield* articles.publish(
          f.auth,
          f.workspaceId,
          article.id,
          command(connection!.id, {
            options: { provider: "webflow", status: "draft" },
          })
        );
        expect(
          (yield* articles
            .configureDestination(f.auth, f.workspaceId, connection!.id, {
              provider: "webflow",
              collectionId: "c0000000000000000000000a",
              bodyField: "body",
            })
            .pipe(Effect.flip))._tag
        ).toBe("ConflictError");
        yield* articles.executePublication(f.workspaceId, publication.id);
        expect(
          (yield* articles.get(f.auth, f.workspaceId, article.id))
            .publications[0]
        ).toMatchObject({
          status: "succeeded",
          remoteId: "580e64008c9a982ac9b8b754",
          remoteUrl: null,
        });
        expect(
          (yield* articles
            .configureDestination(f.auth, f.workspaceId, connection!.id, {
              provider: "webflow",
              collectionId: "c0000000000000000000000b",
              bodyField: "body",
            })
            .pipe(Effect.flip))._tag
        ).toBe("ConflictError");
        const remapped = yield* articles.configureDestination(
          f.auth,
          f.workspaceId,
          connection!.id,
          {
            provider: "webflow",
            collectionId: "c0000000000000000000000a",
            bodyField: "body",
          }
        );
        expect(remapped.destination).toBe("Collection: Posts");
      })
    );
  });

  it("keeps new providers behind the installation flag and their configuration", async () => {
    const h = harness(undefined, "hosted");
    await h.run(
      Effect.gen(function* () {
        const f = yield* owner;
        yield* provisionPaidSubscription(f.auth.userId);
        const articles = yield* ArticleService;
        expect(
          (yield* articles.connections(f.auth, f.workspaceId)).providers
        ).toEqual({ shopify: false, wix: false, webflow: false });
        expect(
          (yield* articles
            .beginAuthorization(f.auth, f.workspaceId, "webflow", {})
            .pipe(Effect.flip))._tag
        ).toBe("ForbiddenError");
      })
    );
    const enabled = harness();
    await enabled.run(
      Effect.gen(function* () {
        const f = yield* owner;
        expect(
          (yield* (yield* ArticleService).connections(f.auth, f.workspaceId))
            .providers
        ).toEqual({ shopify: true, wix: true, webflow: true });
      })
    );
    expect(enabled.cmsRequests).toHaveLength(0);
  });
});

describe("hosted article and CMS account quotas", () => {
  it("counts authored articles once, edits and destination reconnects free, and enforces the remaining limit", async () => {
    const h = harness(undefined, "hosted", true);
    await h.run(
      Effect.gen(function* () {
        const owner = yield* (yield* IdentityService).resolve({
          sub: crypto.randomUUID(),
        });
        yield* provisionPaidSubscription(owner.user.id, "ECHO");
        const auth = session(owner.user.id);
        const workspaceId = owner.personalWorkspace!.id;
        const articles = yield* ArticleService;
        const sql = yield* SqlClient.SqlClient;
        const first = yield* articles.connectWordPress(
          auth,
          workspaceId,
          wordpressInput
        );
        const again = yield* articles.connectWordPress(auth, workspaceId, {
          ...wordpressInput,
          applicationPassword: "rotated-password",
        });
        expect(again.id).toBe(first.id);
        yield* sql`UPDATE subscriptions SET monthly_posts=149 WHERE billing_owner_user_id=${owner.user.id}`;
        const key = crypto.randomUUID();
        const results = yield* Effect.all(
          Array.from({ length: 5 }, () =>
            articles.create(auth, workspaceId, {
              content: content(),
              idempotencyKey: key,
            })
          ),
          { concurrency: "unbounded" }
        );
        expect(new Set(results.map((r) => r.id)).size).toBe(1);
        yield* articles.save(auth, workspaceId, results[0]!.id, {
          expectedVersion: 1,
          content: content("Edited"),
        });
        expect(
          (yield* articles
            .create(auth, workspaceId, {
              content: content(),
              idempotencyKey: crypto.randomUUID(),
            })
            .pipe(Effect.flip))._tag
        ).toBe("QuotaExceededError");
        expect(
          (yield* sql<{
            posts: string;
            connections: string;
          }>`SELECT monthly_posts::text AS posts,social_accounts::text AS connections FROM subscriptions WHERE billing_owner_user_id=${owner.user.id}`)[0]
        ).toEqual({ posts: "150", connections: "1" });
      })
    );
  });
  it("charges a funded agency account for actual CMS and article rows without using the author's personal balance", async () => {
    const h = harness(undefined, "hosted", true);
    await h.run(
      Effect.gen(function* () {
        const owner = yield* (yield* IdentityService).resolve({
          sub: crypto.randomUUID(),
        });
        yield* provisionPaidSubscription(owner.user.id, "ECHO");
        const auth = session(owner.user.id);
        const created = yield* (yield* AgencyService).create(auth, {
          name: "Editorial agency",
        });
        const sql = yield* SqlClient.SqlClient;
        const articles = yield* ArticleService;
        const account = (yield* sql<{
          id: string;
        }>`SELECT id FROM billing_accounts WHERE agency_id=${created.id}`)[0]!
          .id;
        const workspaceId = makeId(WorkspaceId);
        yield* sql`INSERT INTO workspaces(id,name,agency_id,billing_account_id,billing_owner_user_id,is_personal) VALUES(${workspaceId},'Editorial customer',${created.id},${account},NULL,false)`;
        yield* sql`INSERT INTO workspace_members(id,workspace_id,user_id,role) VALUES(${makeId(MemberId)},${workspaceId},${owner.user.id},'admin')`;
        expect(
          (yield* articles
            .connectWordPress(auth, workspaceId, wordpressInput)
            .pipe(Effect.flip))._tag
        ).toBe("ForbiddenError");
        yield* sql`INSERT INTO subscriptions(id,billing_account_id,billing_owner_user_id,plan,status,provider_subscription_id,current_period_start,current_period_end) VALUES(${crypto.randomUUID()},${account},NULL,'VIBE','active',${crypto.randomUUID()},now()-interval '1 day',now()+interval '1 month')`;
        yield* articles.connectWordPress(auth, workspaceId, wordpressInput);
        yield* articles.create(auth, workspaceId, {
          content: content(),
          idempotencyKey: crypto.randomUUID(),
        });
        expect(
          (yield* sql<{
            posts: string;
            connections: string;
          }>`SELECT monthly_posts::text AS posts,social_accounts::text AS connections FROM subscriptions WHERE billing_account_id=${account}`)[0]
        ).toEqual({ posts: "1", connections: "1" });
        expect(
          (yield* sql<{
            posts: string;
            connections: string;
          }>`SELECT monthly_posts::text AS posts,social_accounts::text AS connections FROM subscriptions WHERE billing_owner_user_id=${owner.user.id}`)[0]
        ).toEqual({ posts: "0", connections: "0" });
        yield* sql`UPDATE subscriptions SET status='expired' WHERE billing_account_id=${account}`;
        expect(
          (yield* articles
            .create(auth, workspaceId, {
              content: content(),
              idempotencyKey: crypto.randomUUID(),
            })
            .pipe(Effect.flip))._tag
        ).toBe("ForbiddenError");
        yield* sql`UPDATE subscriptions SET status='active' WHERE billing_account_id=${account}`;
        yield* sql`DELETE FROM workspace_members WHERE workspace_id=${workspaceId} AND user_id=${owner.user.id}`;
        expect(
          (yield* articles
            .create(auth, workspaceId, {
              content: content(),
              idempotencyKey: crypto.randomUUID(),
            })
            .pipe(Effect.flip))._tag
        ).toBe("ForbiddenError");
      })
    );
  });
});

it("lists every article once across tied timestamps, boundary edits and workspace changes", async () => {
  const h = harness();
  await h.run(
    Effect.gen(function* () {
      const f = yield* fixture;
      const articles = yield* ArticleService;
      const sql = yield* SqlClient.SqlClient;
      expect(yield* articles.list(f.auth, f.workspaceId)).toEqual({
        data: [],
        nextCursor: null,
      });
      yield* sql`WITH created AS (
   INSERT INTO articles(id,workspace_id,draft_revision_id,draft_version,creation_key,created_by_user_id,updated_at)
   SELECT gen_random_uuid()::text,${f.workspaceId},gen_random_uuid()::text,1,n::text,${f.auth.userId},
   '2026-01-01T00:00:00.123456Z'::timestamptz - CASE WHEN n=102 THEN interval '1 microsecond' ELSE interval '0 seconds' END
   FROM generate_series(1,102) n RETURNING *)
   INSERT INTO article_revisions(id,article_id,revision_number,content,created_by_user_id)
   SELECT draft_revision_id,id,1,${JSON.stringify(content())}::jsonb,created_by_user_id FROM created`;
      const first = yield* articles.list(f.auth, f.workspaceId);
      expect(first.data).toHaveLength(100);
      expect(first.nextCursor).toBeTruthy();
      const cursor = first.nextCursor!;
      yield* articles.save(f.auth, f.workspaceId, first.data[99]!.id, {
        expectedVersion: 1,
        content: content("Moved to front"),
      });
      const second = yield* articles.list(f.auth, f.workspaceId, cursor);
      expect(second.nextCursor).toBeNull();
      expect(second.data).toHaveLength(2);
      expect(
        new Set([...first.data, ...second.data].map((row) => row.id)).size
      ).toBe(102);
      expect(
        (yield* articles
          .list(f.strangerAuth, f.workspaceId, cursor)
          .pipe(Effect.flip))._tag
      ).toBe("ForbiddenError");
      expect(
        (yield* articles
          .list(f.strangerAuth, f.strangerWorkspaceId, cursor)
          .pipe(Effect.flip))._tag
      ).toBe("ValidationError");
    })
  );
});
