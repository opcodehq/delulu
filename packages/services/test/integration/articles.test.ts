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
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgencyService } from "../../src/agency";
import {
  ArticlePublishingConfig,
  ArticleService,
  WordPressOAuthConfig,
} from "../../src/articles";
import { AuthorizationService } from "../../src/authorization";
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

const harness = (
  respond?: (
    input: WordPressRequest
  ) => Effect.Effect<unknown, WordPressRequestError>,
  mode: "self_hosted" | "hosted" = "self_hosted",
  hostedPublishingEnabled = false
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
  const prepared: JobIntent[] = [];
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
              content: { rendered: "<p>Post</p>" },
              title: { rendered: "Post" },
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
    ])
  );
  const app = Layer.mergeAll(
    Articles,
    IdentityService.layer,
    AgencyService.layer
  ).pipe(Layer.provideMerge(Pg));
  return {
    requests,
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
