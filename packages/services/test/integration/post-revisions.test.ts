import type { PostWrite } from "@delulu/contracts";
import {
  ConnectionId,
  MediaId,
  makeId,
  PostGroupId,
  type WorkspaceId,
} from "@delulu/core";
import type { GoogleBusinessSettings } from "@delulu/core/publishing/google-business";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import {
  Effect,
  String as EffectString,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { IdentityService } from "../../src/identity";
import { JobIntent, JobTransport } from "../../src/job-transport";
import { JobService } from "../../src/jobs";
import { MembershipService } from "../../src/membership";
import { PostService } from "../../src/posts";
import { requestFingerprint } from "../../src/request-fingerprint";
import { ReviewService } from "../../src/reviews";
import { communityProductQuota } from "./product-policy";

const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: true,
});
const pinIssue = /Pinterest|Pin title/;
const prepared: JobIntent[] = [];
const Jobs = JobService.layer.pipe(
  Layer.provide(
    Layer.succeed(
      JobTransport,
      JobTransport.of({
        prepare: async (intent) => {
          prepared.push(
            Schema.decodeUnknownSync(JobIntent)(
              JSON.parse(JSON.stringify(intent))
            )
          );
        },
      })
    )
  )
);
const Posts = PostService.layer.pipe(
  Layer.provide([Jobs, communityProductQuota])
);
const App = Layer.mergeAll(
  IdentityService.layer,
  MembershipService.layer,
  Posts,
  ReviewService.layer.pipe(Layer.provide([Jobs, Posts]))
).pipe(Layer.provideMerge(Pg));

const fixture = Effect.gen(function* () {
  const identity = yield* IdentityService;
  const memberships = yield* MembershipService;
  const sql = yield* SqlClient.SqlClient;
  const owner = yield* identity.resolve({ sub: crypto.randomUUID() });
  const workspaceId = owner.personalWorkspace!.id as WorkspaceId;
  const member = Option.getOrThrow(
    yield* memberships.resolve({ workspaceId, userId: owner.user.id })
  );
  const connectionId = makeId(ConnectionId);
  yield* sql`INSERT INTO connections(id, workspace_id, platform, profile_id, access_token)
    VALUES (${connectionId}, ${workspaceId}, 'LINKEDIN', ${crypto.randomUUID()}, 'unused')`;
  const groupId = makeId(PostGroupId);
  const value: typeof PostWrite.Type = {
    groups: [
      {
        id: groupId,
        isDefault: true,
        segments: [{ text: "Selected content", media: [] }],
      },
    ],
    targets: [
      {
        connectionId,
        groupId,
        settings: { platform: "LINKEDIN", values: { visibility: "PUBLIC" } },
        scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    ],
    intent: "schedule",
  };
  return {
    workspaceId,
    actor: { memberId: member.memberId, role: member.role },
    value,
  };
});
const changed = (
  value: typeof PostWrite.Type,
  text: string
): typeof PostWrite.Type => ({
  ...value,
  intent: "draft",
  groups: value.groups.map((group) => ({
    ...group,
    segments: [{ text, media: [] }],
  })),
});

describe("immutable social revisions", () => {
  it("paginates posts with equal creation times in ID order and keeps totals past the end", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { workspaceId, actor, value } = yield* fixture;
        const posts = yield* PostService;
        const sql = yield* SqlClient.SqlClient;
        const ids: string[] = [];
        for (let i = 0; i < 6; i++) {
          const draft = yield* posts.create({
            workspaceId,
            actor,
            value: changed(value, "draft " + i),
          });
          ids.push(draft.id);
        }
        yield* sql`UPDATE posts SET created_at=now() WHERE workspace_id=${workspaceId}`;
        for (const status of [undefined, "draft,scheduled", "published"]) {
          const expected = status === "published" ? [] : [...ids].sort();
          const received: string[] = [];
          for (const offset of [0, 2, 4, 6]) {
            const page = yield* posts.list({
              workspaceId,
              limit: 2,
              offset,
              status,
            });
            expect(page.total).toBe(expected.length);
            expect(page.data.map((item) => item.id)).toEqual(
              expected.slice(offset, offset + 2)
            );
            received.push(...page.data.map((item) => item.id));
          }
          expect(received).toEqual(expected);
        }
      }).pipe(Effect.provide(App))
    );
  });

  it("checks LinkedIn mentions against the submitted group before review or scheduling", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const groupId = makeId(PostGroupId);
        const mentions = [
          { start: 3, name: "Jane", urn: "urn:li:person:Jane123" },
        ];
        const settings = {
          platform: "LINKEDIN",
          values: { visibility: "PUBLIC", mentions },
        } as const;
        const value = {
          ...setup.value,
          targets: [{ ...setup.value.targets[0]!, groupId, settings }],
          groups: [
            ...setup.value.groups,
            {
              id: groupId,
              isDefault: false,
              segments: [{ text: "🌱 Jane", media: [] }],
            },
          ],
        };
        const count = prepared.length;
        for (const submitForReview of [true, false]) {
          const result = yield* posts
            .create({
              ...setup,
              value: {
                ...value,
                submitForReview,
                targets: [{ ...setup.value.targets[0]!, settings }],
                groups: setup.value.groups,
              },
            })
            .pipe(Effect.result);
          expect(result).toMatchObject({
            _tag: "Failure",
            failure: {
              issues: [{ path: "targets[0].settings.values.mentions" }],
            },
          });
        }
        expect(prepared).toHaveLength(count);
        const accepted = yield* posts.create({ ...setup, value });
        expect(accepted.targets[0]?.settings).toEqual(settings);
      }).pipe(Effect.provide(App))
    );
  });

  it("requires a single ready workspace image for an attached LinkedIn card thumbnail", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const posts = yield* PostService;
        const id = makeId(MediaId);
        yield* sql`INSERT INTO media (id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status)
       VALUES (${id},${setup.workspaceId},'demo.mp4','https://example.test/demo.mp4','video','video/mp4',100,'ready')`;
        const settings = {
          platform: "LINKEDIN",
          values: {
            visibility: "PUBLIC",
            card: { uri: "https://example.test/story", title: "News" },
          },
        } as const;
        const create = (format: "poll" | "reshare" | "card" = "card") =>
          posts.create({
            ...setup,
            value: {
              ...setup.value,
              targets: [
                {
                  ...setup.value.targets[0]!,
                  settings:
                    format === "reshare"
                      ? {
                          platform: "LINKEDIN",
                          values: {
                            visibility: "PUBLIC",
                            reshareOf: "urn:li:share:42",
                          },
                        }
                      : format === "poll"
                        ? {
                            platform: "LINKEDIN",
                            values: {
                              visibility: "PUBLIC",
                              poll: {
                                question: "Which day?",
                                options: ["Monday", "Tuesday"],
                                duration: "THREE_DAYS",
                              },
                            },
                          }
                        : settings,
                },
              ],
              groups: [
                {
                  ...setup.value.groups[0]!,
                  segments: [
                    { text: "Caption", media: [{ id, altText: "Cover" }] },
                  ],
                },
              ],
            },
          });
        const before = prepared.length;
        expect(yield* create().pipe(Effect.result)).toMatchObject({
          _tag: "Failure",
          failure: { issues: [{ path: "targets[0].settings.values.card" }] },
        });
        expect(prepared.length).toBe(before);
        yield* sql`UPDATE media SET media_type='image',mime_type='image/png',bucket_key='cover.png',url='https://example.test/cover.png' WHERE id=${id}`;
        expect(yield* create("reshare").pipe(Effect.result)).toMatchObject({
          _tag: "Failure",
          failure: {
            issues: [{ path: "targets[0].settings.values.reshareOf" }],
          },
        });
        expect(yield* create("poll").pipe(Effect.result)).toMatchObject({
          _tag: "Failure",
          failure: { issues: [{ path: "targets[0].settings.values.poll" }] },
        });
        expect(prepared.length).toBe(before);
        const result = yield* create();
        expect(result.targets[0]?.settings).toEqual(settings);
        expect(result.selectedGroups?.[0]?.segments[0]?.media[0]?.altText).toBe(
          "Cover"
        );
      }).pipe(Effect.provide(App))
    );
  });
  it("checks all LinkedIn media before review, scheduling and immediate publication", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const other = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const posts = yield* PostService;
        const video = makeId(MediaId);
        const doc = makeId(MediaId);
        const foreign = makeId(MediaId);
        yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status)
        VALUES (${video},${setup.workspaceId},${video},'https://example.test/movie','video','video/mp4',76800,'ready'),
        (${doc},${setup.workspaceId},${doc},'https://example.test/slides','document','application/pdf',104857600,'ready'),
        (${foreign},${other.workspaceId},${foreign},'https://example.test/private','image','image/jpeg',500,'ready')`;
        const content = (ids: string[], text = "News") => ({
          ...setup.value,
          groups: [
            {
              ...setup.value.groups[0]!,
              segments: [{ text, media: ids.map((id) => ({ id })) }],
            },
          ],
        });
        const before = prepared.length;
        const reject = Effect.fn("rejectInvalidLinkedInPost")(function* (
          ids: string[],
          message: string,
          text?: string
        ) {
          for (const intent of ["schedule", "publish_now"] as const) {
            const value = content(ids, text);
            const failure = yield* posts
              .create({
                ...setup,
                value: {
                  ...value,
                  intent,
                  submitForReview: intent === "schedule",
                  targets: value.targets.map((target) => ({
                    ...target,
                    scheduledAt:
                      intent === "schedule" ? target.scheduledAt : null,
                  })),
                },
              })
              .pipe(Effect.flip);
            expect(failure).toMatchObject({
              _tag: "ValidationError",
              issues: expect.arrayContaining([
                expect.objectContaining({
                  message: expect.stringContaining(message),
                }),
              ]),
            });
          }
        });
        yield* reject([doc, video], "mixing");
        yield* reject([foreign], "ready");
        yield* reject([makeId(MediaId)], "ready");
        yield* reject([], "3000", "a".repeat(3001));
        yield* sql`UPDATE media SET deleted_at=now() WHERE id=${doc}`;
        yield* reject([doc], "ready");
        yield* sql`UPDATE media SET deleted_at=NULL,status='pending' WHERE id=${doc}`;
        yield* reject([doc], "ready");
        yield* sql`UPDATE media SET status='ready',size_bytes=104857601 WHERE id=${doc}`;
        yield* reject([doc], "100MB");
        yield* sql`UPDATE media SET size_bytes=76799 WHERE id=${video}`;
        yield* reject([video], "75KB");
        expect(prepared).toHaveLength(before);
        const draft = yield* posts.create({
          ...setup,
          value: { ...content([doc, video]), intent: "draft" },
        });
        expect(draft.status).toBe("draft");
        yield* sql`UPDATE media SET size_bytes=104857600 WHERE id=${doc}`;
        const selected = yield* posts.update({
          ...setup,
          postId: draft.id,
          value: {
            ...content([doc]),
            expectedDraftVersion: draft.draftVersion,
            replaceSelectedRevision: true,
          },
        });
        expect(selected.status).toBe("scheduled");
      }).pipe(Effect.provide(App))
    );
  });

  it("rejects a 21st LinkedIn attachment before queueing a delivery", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const group = setup.value.groups[0]!;
        const media = Array.from({ length: 21 }, () => ({
          id: makeId(MediaId),
        }));
        const result = yield* posts
          .create({
            ...setup,
            value: {
              ...setup.value,
              groups: [
                { ...group, segments: [{ text: "Product line", media }] },
              ],
            },
          })
          .pipe(Effect.result);
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure).toMatchObject({
            _tag: "ValidationError",
            issues: [{ message: "LinkedIn supports at most 20 images" }],
          });
        }
      }).pipe(Effect.provide(App))
    );
  });

  it.each([
    "CONNECTIONS",
    "LOGGED_IN",
  ] as const)("preserves %s LinkedIn drafts but never queues them for a Page", async (visibility) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const posts = yield* PostService;
        const target = setup.value.targets[0]!;
        const settings = {
          platform: "LINKEDIN",
          values: {
            visibility,
            disableResharing: true,
            card: { uri: "https://example.test/news", title: "News" },
          },
        } as const;
        const value = { ...setup.value, targets: [{ ...target, settings }] };
        const member = yield* posts.create({ ...setup, value });
        expect(member.targets[0]?.settings).toEqual(settings);
        yield* sql`UPDATE connections SET metadata = '{"linkedinTargetType":"organization"}'::jsonb WHERE id = ${target.connectionId}`;
        const draft = yield* posts.create({
          ...setup,
          value: { ...value, intent: "draft" },
        });
        expect(draft.draftTargets[0]?.settings).toEqual(settings);
        const count = prepared.length;
        const result = yield* posts
          .create({ ...setup, value })
          .pipe(Effect.result);
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure).toMatchObject({
            _tag: "ValidationError",
            issues: [{ path: "targets[0].settings.values.visibility" }],
          });
        }
        expect(prepared).toHaveLength(count);
        const review = yield* posts
          .create({ ...setup, value: { ...value, submitForReview: true } })
          .pipe(Effect.result);
        expect(review).toMatchObject({
          _tag: "Failure",
          failure: {
            issues: [{ path: "targets[0].settings.values.visibility" }],
          },
        });
        expect(prepared).toHaveLength(count);
        const page = yield* posts.create(setup);
        expect(page.targets[0]?.settings).toEqual(target.settings);
      }).pipe(Effect.provide(App))
    );
  });

  it("holds incomplete Pins out of review and scheduling without blocking draft saves", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const posts = yield* PostService;
        const target = setup.value.targets[0]!;
        yield* sql`UPDATE connections SET platform='PINTEREST' WHERE id=${target.connectionId}`;
        const id = makeId(MediaId);
        yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status)
VALUES (${id},${setup.workspaceId},'video.mp4','https://example.test/video.mp4','video','video/mp4',100,'ready')`;
        const segment = { text: "Description", title: "Pin", media: [{ id }] };
        const write = (
          segments: (typeof setup.value.groups)[number]["segments"],
          boardId: string,
          mode: "review" | "draft" | "schedule"
        ) =>
          posts.create({
            ...setup,
            value: {
              ...setup.value,
              intent: mode === "draft" ? "draft" : "schedule",
              submitForReview: mode === "review",
              groups: setup.value.groups.map((group) => ({
                ...group,
                segments,
              })),
              targets: [
                {
                  ...target,
                  settings: { platform: "PINTEREST", values: { boardId } },
                },
              ],
            },
          });
        const before = prepared.length;
        expect(
          (yield* write([{ text: "Draft", media: [] }], "", "draft")).status
        ).toBe("draft");
        for (const mode of ["review", "schedule"] as const) {
          for (const [segments, board] of [
            [[segment], ""],
            [[{ ...segment, media: [] }], "222"],
            [[{ ...segment, media: [{ id: makeId(MediaId) }] }], "222"],
            [[{ ...segment, title: "x".repeat(101) }], "222"],
            [[{ ...segment, text: "x".repeat(501) }], "222"],
            [[segment, segment], "222"],
          ] as const) {
            const result = yield* write(segments, board, mode).pipe(
              Effect.result
            );
            expect(result).toMatchObject({
              _tag: "Failure",
              failure: {
                _tag: "ValidationError",
                issues: expect.arrayContaining([
                  expect.objectContaining({
                    message: expect.stringMatching(pinIssue),
                  }),
                ]),
              },
            });
          }
        }
        expect(prepared.length).toBe(before);
        expect((yield* write([segment], "222", "schedule")).status).toBe(
          "scheduled"
        );
      }).pipe(Effect.provide(App))
    );
  });
  it("persists authored Pinterest destinations through revisions and reload without changing selected settings", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const posts = yield* PostService;
        const target = setup.value.targets[0]!;
        yield* sql`UPDATE connections SET platform = 'PINTEREST' WHERE id = ${target.connectionId}`;
        const settings = {
          platform: "PINTEREST" as const,
          values: {
            boardId: "222",
            boardSectionId: "333",
            destinationLink: "https://shop.example.test/vase",
          },
        };
        const id = makeId(MediaId);
        yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status)
VALUES (${id},${setup.workspaceId},'vase.jpg','https://example.test/vase.jpg','image','image/jpeg',100,'ready')`;
        const selected = yield* posts.create({
          ...setup,
          value: {
            ...setup.value,
            groups: setup.value.groups.map((group) => ({
              ...group,
              segments: [{ text: "Vase", media: [{ id }] }],
            })),
            targets: [{ ...target, settings }],
          },
        });
        const updated = yield* posts.update({
          ...setup,
          postId: selected.id,
          value: {
            ...setup.value,
            intent: "draft",
            expectedDraftVersion: selected.draftVersion,
            targets: [
              {
                ...target,
                settings: {
                  ...settings,
                  values: { ...settings.values, boardId: "999" },
                },
              },
            ],
          },
        });
        const reloaded = yield* posts.get(setup.workspaceId, updated.id);
        expect(reloaded.targets[0]?.settings).toEqual(settings);
        expect(reloaded.draftTargets[0]?.settings).toEqual({
          ...settings,
          values: { ...settings.values, boardId: "999" },
        });
      }).pipe(Effect.provide(App))
    );
  });

  it("lists legacy Pinterest targets with free-text boards so the board can be reselected", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const posts = yield* PostService;
        const target = setup.value.targets[0]!;
        yield* sql`UPDATE connections SET platform = 'PINTEREST' WHERE id = ${target.connectionId}`;
        const post = yield* posts.create({
          ...setup,
          value: {
            ...setup.value,
            intent: "draft",
            targets: [
              {
                ...target,
                settings: { platform: "PINTEREST", values: {} },
              },
            ],
          },
        });
        yield* sql`UPDATE post_targets SET settings = ${JSON.stringify({
          platform: "PINTEREST",
          values: { boardId: "Recipes" },
        })}::jsonb WHERE id = ${post.targets[0]!.id}`;
        const listed = yield* posts.list({
          workspaceId: setup.workspaceId,
          limit: 50,
          offset: 0,
        });
        const legacy = listed.data.find((entry) => entry.id === post.id);
        expect(legacy?.targets[0]?.settings).toEqual({
          platform: "PINTEREST",
          values: {},
        });
      }).pipe(Effect.provide(App))
    );
  });

  it("preserves the Spotlight locale on a draft and rejects scheduling without video", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const posts = yield* PostService;
        const target = setup.value.targets[0]!;
        yield* sql`UPDATE connections SET platform='SNAPCHAT' WHERE id=${target.connectionId}`;
        const settings = {
          platform: "SNAPCHAT" as const,
          values: { locale: "fr_CA" },
        };
        const value = { ...setup.value, targets: [{ ...target, settings }] };
        const draft = yield* posts.create({
          ...setup,
          value: { ...value, intent: "draft" },
        });
        expect(draft.targets[0]?.settings).toEqual(settings);
        const result = yield* posts
          .create({ ...setup, value })
          .pipe(Effect.result);
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "ValidationError",
            issues: [{ path: "targets[0].settings" }],
          },
        });
        const mediaId = makeId(MediaId);
        yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,duration_seconds,status)
          VALUES(${mediaId},${setup.workspaceId},${mediaId},'https://cdn.example.test/movie.mp4','video','video/mp4',1500,301,'ready')`;
        const withVideo = {
          ...value,
          groups: value.groups.map((group) => ({
            ...group,
            segments: [{ text: "video", media: [{ id: mediaId }] }],
          })),
        };
        expect(
          yield* posts
            .create({ ...setup, value: withVideo })
            .pipe(Effect.result)
        ).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ValidationError" },
        });
        for (const [mime, size] of [
          ["video/webm", 1500],
          ["video/mp4", 293_601_281],
        ] as const) {
          yield* sql`UPDATE media SET duration_seconds=15, mime_type=${mime},size_bytes=${size} WHERE id=${mediaId}`;
          expect(
            yield* posts
              .create({ ...setup, value: withVideo })
              .pipe(Effect.result)
          ).toMatchObject({
            _tag: "Failure",
            failure: {
              _tag: "ValidationError",
              issues: [{ path: "targets[0].settings" }],
            },
          });
        }
        yield* sql`UPDATE media SET size_bytes=293601280 WHERE id=${mediaId}`;
        const caption = (length: number) => ({
          ...withVideo,
          groups: withVideo.groups.map((group) => ({
            ...group,
            segments: [{ text: "🌱".repeat(length), media: [{ id: mediaId }] }],
          })),
        });
        expect(
          yield* posts
            .create({ ...setup, value: caption(161) })
            .pipe(Effect.result)
        ).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "ValidationError",
            issues: [{ path: "targets[0].settings" }],
          },
        });
        const scheduled = yield* posts.create({
          ...setup,
          value: caption(160),
        });
        expect(scheduled.status).toBe("scheduled");
        expect(scheduled.targets[0]?.settings).toEqual(settings);
      }).pipe(Effect.provide(App))
    );
  });

  it("allows an incomplete Pinterest draft but rejects scheduling without an explicit board", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const posts = yield* PostService;
        const target = setup.value.targets[0]!;
        yield* sql`UPDATE connections SET platform = 'PINTEREST' WHERE id = ${target.connectionId}`;
        const value = {
          ...setup.value,
          targets: [
            {
              ...target,
              settings: { platform: "PINTEREST" as const, values: {} },
            },
          ],
        };
        const draft = yield* posts.create({
          ...setup,
          value: { ...value, intent: "draft" },
        });
        expect(draft.status).toBe("draft");
        expect(
          prepared.some(
            (intent) =>
              intent.job?.payload._tag === "PublishTarget" &&
              intent.job.payload.targetId === draft.targets[0]?.id
          )
        ).toBe(false);
        const result = yield* posts
          .create({ ...setup, value })
          .pipe(Effect.result);
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure).toMatchObject({
            _tag: "ValidationError",
            issues: [
              {
                path: "targets[0].settings.values.boardId",
                message:
                  "Select a Pinterest board before scheduling or publishing",
              },
            ],
          });
        }
      }).pipe(Effect.provide(App))
    );
  });

  it("rejects a changed delivery time before accepting a draft for review", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const reviews = yield* ReviewService;
        const actor = { ...setup.actor, role: "editor" as const };
        const draft = yield* posts.create({
          ...setup,
          actor,
          value: changed(setup.value, "Ready for review"),
        });
        const input = {
          workspaceId: setup.workspaceId,
          postId: draft.id,
          ...actor,
        };
        const submit = reviews.act({ ...input, action: { action: "submit" } });
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE post_targets SET scheduled_at=scheduled_at + interval '1 hour' WHERE post_id=${draft.id}`;
        expect(yield* submit.pipe(Effect.flip)).toMatchObject({
          _tag: "ConflictError",
          resource: "review",
        });
        expect(
          yield* reviews.getForPost(setup.workspaceId, draft.id)
        ).toBeNull();
        expect((yield* posts.get(setup.workspaceId, draft.id)).status).toBe(
          "draft"
        );
      }).pipe(Effect.provide(App))
    );
  });
  it("only submits a dated editor draft once and protects an approved schedule", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const reviews = yield* ReviewService;
        const actor = { ...setup.actor, role: "editor" as const };
        const draft = yield* posts.create({
          ...setup,
          actor,
          value: changed(setup.value, "Ready for review"),
        });
        const input = {
          workspaceId: setup.workspaceId,
          postId: draft.id,
          ...actor,
        };
        const submit = reviews.act({ ...input, action: { action: "submit" } });
        expect((yield* submit).status).toBe("pending");
        expect((yield* submit.pipe(Effect.flip))._tag).toBe("ConflictError");
        yield* reviews.act({
          ...input,
          ...setup.actor,
          action: { action: "approve" },
        });
        expect((yield* submit.pipe(Effect.flip))._tag).toBe("ConflictError");
        expect((yield* posts.get(setup.workspaceId, draft.id)).status).toBe(
          "scheduled"
        );
        expect(
          (yield* reviews.getForPost(setup.workspaceId, draft.id))?.status
        ).toBe("approved");
      }).pipe(Effect.provide(App))
    );
  });
  it.each([
    "reply",
    "schedule",
    "group",
    "missing",
  ] as const)("refuses approval after the active %s target changes", async (change) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const posts = yield* PostService;
        const reviews = yield* ReviewService;
        const original = setup.value.targets[0]!;
        const second = makeId(ConnectionId);
        yield* sql`INSERT INTO connections(id, workspace_id, platform, profile_id, access_token)
          VALUES (${second}, ${setup.workspaceId}, 'LINKEDIN', ${crypto.randomUUID()}, 'unused')`;
        yield* sql`UPDATE connections SET platform='TWITTER' WHERE id=${original.connectionId}`;
        const scheduledAt = new Date(Date.now() + 3_600_000)
          .toISOString()
          .replace("Z", "+00:00");
        const settings = {
          platform: "TWITTER" as const,
          values: {
            replyRestriction: "everyone" as const,
            replyToTweetId: "123",
          },
        };
        const post = yield* posts.create({
          ...setup,
          value: {
            ...setup.value,
            submitForReview: true,
            targets: [
              { ...original, scheduledAt, settings },
              { ...original, connectionId: second },
            ],
          },
        });
        const target = post.targets.find(
          (t) => t.connectionId === original.connectionId
        )!;
        const approve = reviews.act({
          workspaceId: setup.workspaceId,
          postId: post.id,
          ...setup.actor,
          action: {
            action: "approve",
            expectedRevisionId: post.selectedRevisionId!,
          },
        });
        if (change === "reply") {
          yield* sql`UPDATE post_targets SET settings=jsonb_set(settings,'{values,replyToTweetId}','"456"') WHERE id=${target.id}`;
        } else if (change === "schedule") {
          yield* sql`UPDATE post_targets SET scheduled_at=NULL WHERE id=${target.id}`;
        } else if (change === "group") {
          yield* sql`UPDATE post_targets SET group_id=${makeId(PostGroupId)} WHERE id=${target.id}`;
        } else {
          yield* sql`UPDATE post_targets SET superseded_at=now() WHERE id=${target.id}`;
        }
        const result = yield* approve.pipe(Effect.result);
        expect(result).toMatchObject({ failure: { _tag: "ConflictError" } });
        expect(
          (yield* reviews.getForPost(setup.workspaceId, post.id))?.status
        ).toBe("pending");
        expect((yield* posts.get(setup.workspaceId, post.id)).status).toBe(
          "pending_review"
        );
        const jobs = () =>
          prepared.filter(
            (entry) =>
              post.targets.some(
                (t) => entry.key === "publish-target:" + t.id
              ) && entry.job !== null
          );
        expect(jobs()).toHaveLength(0);
        yield* sql`UPDATE post_targets SET group_id=${original.groupId},settings=${JSON.stringify(settings)}::jsonb,scheduled_at=${new Date(scheduledAt)},superseded_at=NULL WHERE id=${target.id}`;
        expect((yield* approve).status).toBe("approved");
        expect(jobs()).toHaveLength(2);
      }).pipe(Effect.provide(App))
    );
  });
  it("rejects a past replacement time without dispatching a missed slot", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const reviews = yield* ReviewService;
        const posts = yield* PostService;
        const past = new Date(Date.now() - 60_000).toISOString();
        const post = yield* posts.create({
          ...setup,
          value: {
            ...setup.value,
            submitForReview: true,
            targets: setup.value.targets.map((t) => ({
              ...t,
              scheduledAt: past,
            })),
          },
        });
        const reschedule = (scheduledAt: string) =>
          reviews.act({
            workspaceId: setup.workspaceId,
            postId: post.id,
            ...setup.actor,
            action: {
              action: "approve",
              missedSlot: "reschedule",
              scheduledAt,
            },
          });
        expect((yield* reschedule(past).pipe(Effect.flip))._tag).toBe(
          "ConflictError"
        );
        expect((yield* posts.get(setup.workspaceId, post.id)).status).toBe(
          "pending_review"
        );
        const jobs = () =>
          prepared.filter(
            (i) =>
              i.key === "publish-target:" + post.targets[0]?.id &&
              i.job !== null
          );
        expect(jobs()).toHaveLength(0);
        const future = new Date(Date.now() + 3_600_000).toISOString();
        expect((yield* reschedule(future)).status).toBe("approved");
        expect(
          (yield* posts.get(setup.workspaceId, post.id)).targets[0]?.scheduledAt
        ).toBe(future);
        expect(jobs()).toHaveLength(1);
      }).pipe(Effect.provide(App))
    );
  });
  it("keeps editor draft saves out of the queue until a publication is selected", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const reviews = yield* ReviewService;
        const actor = { ...setup.actor, role: "editor" as const };
        const value = {
          ...setup.value,
          intent: "draft" as const,
          targets: setup.value.targets.map((t) => ({
            ...t,
            scheduledAt: null,
          })),
        };
        const draft = yield* posts.create({ ...setup, actor, value });
        expect(draft.status).toBe("draft");
        expect(
          yield* reviews.getForPost(setup.workspaceId, draft.id)
        ).toBeNull();
        const undated = yield* reviews
          .act({
            workspaceId: setup.workspaceId,
            postId: draft.id,
            ...actor,
            action: { action: "submit" },
          })
          .pipe(Effect.result);
        expect(undated).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ConflictError" },
        });
        const edited = yield* posts.update({
          ...setup,
          actor,
          postId: draft.id,
          value: changed(value, "Still drafting"),
        });
        expect(edited.status).toBe("draft");
        expect(
          yield* reviews.getForPost(setup.workspaceId, draft.id)
        ).toBeNull();
        const scheduled = yield* posts.update({
          ...setup,
          actor,
          postId: draft.id,
          value: { ...setup.value, replaceSelectedRevision: true },
        });
        expect(scheduled.status).toBe("pending_review");
        expect(
          (yield* reviews.getForPost(setup.workspaceId, draft.id))?.revisionId
        ).toBe(scheduled.selectedRevisionId);
        expect(
          prepared.some(
            (intent) =>
              intent.key === "publish-target:" + scheduled.targets[0]?.id &&
              intent.job !== null
          )
        ).toBe(false);
        const withdrawn = yield* reviews.act({
          workspaceId: setup.workspaceId,
          postId: draft.id,
          ...actor,
          action: { action: "withdraw" },
        });
        const saved = yield* posts.update({
          ...setup,
          actor,
          postId: draft.id,
          value: changed(value, "After withdrawal"),
        });
        expect(saved.status).toBe("draft");
        expect(saved.selectedRevisionId).toBe(scheduled.selectedRevisionId);
        expect(yield* reviews.getForPost(setup.workspaceId, draft.id)).toEqual(
          withdrawn
        );
        const replacement = yield* posts
          .update({
            ...setup,
            actor,
            postId: draft.id,
            value: { ...value, replaceSelectedRevision: true },
          })
          .pipe(Effect.exit);
        expect(replacement._tag).toBe("Failure");
        expect(yield* reviews.getForPost(setup.workspaceId, draft.id)).toEqual(
          withdrawn
        );
      }).pipe(Effect.provide(App))
    );
  });
  it("keeps an incomplete Business Profile event as a draft but rejects scheduling it", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const sql = yield* SqlClient.SqlClient;
        const posts = yield* PostService;
        const target = setup.value.targets[0]!;
        yield* sql`UPDATE connections SET platform = 'GOOGLE_BUSINESS' WHERE id = ${target.connectionId}`;
        const withSettings = (values: GoogleBusinessSettings) => ({
          ...setup.value,
          targets: [
            {
              ...target,
              settings: { platform: "GOOGLE_BUSINESS" as const, values },
            },
          ],
        });
        const incomplete = withSettings({
          topicType: "EVENT",
          eventTitle: "Open day",
        });
        const draft = yield* posts.create({
          ...setup,
          value: { ...incomplete, intent: "draft" },
        });
        expect(draft.status).toBe("draft");
        expect(draft.targets[0]?.settings).toEqual({
          platform: "GOOGLE_BUSINESS",
          values: { topicType: "EVENT", eventTitle: "Open day" },
        });
        const reviews = yield* ReviewService;
        const input = { workspaceId: setup.workspaceId, postId: draft.id };
        const directReview = yield* reviews
          .act({
            ...input,
            memberId: setup.actor.memberId,
            role: "editor",
            action: { action: "submit" },
          })
          .pipe(Effect.result);
        expect(directReview).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ConflictError" },
        });
        const immediate = yield* posts
          .publishNow({ ...input, actor: setup.actor })
          .pipe(Effect.result);
        expect(immediate).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ConflictError" },
        });
        expect((yield* posts.get(setup.workspaceId, draft.id)).status).toBe(
          "draft"
        );
        const review = yield* posts
          .create({
            ...setup,
            value: { ...incomplete, submitForReview: true },
          })
          .pipe(Effect.result);
        expect(review).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "ValidationError",
            issues: [
              { message: "Add a start and end date and time for your event" },
            ],
          },
        });
        const rejected = yield* posts
          .create({ ...setup, value: incomplete })
          .pipe(Effect.result);
        expect(rejected._tag).toBe("Failure");
        if (rejected._tag === "Failure") {
          expect(rejected.failure).toMatchObject({
            _tag: "ValidationError",
            issues: [
              {
                path: "targets[0].settings",
                message: "Add a start and end date and time for your event",
              },
            ],
          });
        }
        const photo = makeId(MediaId);
        const video = makeId(MediaId);
        yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status)
          VALUES (${photo},${setup.workspaceId},'bakery.jpg','https://example.test/bakery.jpg','image','image/jpeg',50,'ready'),
          (${video},${setup.workspaceId},'bakery.mp4','https://example.test/bakery.mp4','video','video/mp4',500,'ready')`;
        const group = (text: string, ids: (typeof photo)[]) => ({
          ...setup.value.groups[0]!,
          segments: [{ text, media: ids.map((id) => ({ id })) }],
        });
        for (const [candidate, expected] of [
          [group("Open", [video]), "photos only"],
          [group("Open", [photo, photo]), "one photo"],
          [group("a".repeat(1501), []), "1500"],
        ] as const) {
          const invalid = yield* posts
            .create({
              ...setup,
              value: {
                ...withSettings({ topicType: "STANDARD" }),
                submitForReview: true,
                groups: [candidate],
              },
            })
            .pipe(Effect.result);
          expect(invalid).toMatchObject({
            _tag: "Failure",
            failure: {
              _tag: "ValidationError",
              issues: expect.arrayContaining([
                expect.objectContaining({
                  message: expect.stringContaining(expected),
                }),
              ]),
            },
          });
        }
        const scheduled = yield* posts.create({
          ...setup,
          value: {
            ...withSettings({
              topicType: "EVENT",
              eventTitle: "Open day",
              eventStart: "2027-05-01T10:00",
              eventEnd: "2027-05-01T16:00",
              callToActionType: "SIGN_UP",
              callToActionUrl: "https://bakery.example.test/rsvp",
            }),
            groups: [group("", [photo])],
          },
        });
        expect(scheduled.targets[0]?.settings.platform).toBe("GOOGLE_BUSINESS");
      }).pipe(Effect.provide(App))
    );
  });

  it("returns one post and enqueues once for concurrent identical scoped submissions", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const value = {
          ...setup.value,
          externalSubmissionId: `concurrent-${crypto.randomUUID()}`,
        };
        const outcomes = yield* Effect.all(
          Array.from({ length: 8 }, () =>
            posts.create({ ...setup, value }).pipe(Effect.exit)
          ),
          { concurrency: 8 }
        );
        expect(outcomes.every((outcome) => outcome._tag === "Success")).toBe(
          true
        );
        const created = outcomes.flatMap((outcome) =>
          outcome._tag === "Success" ? [outcome.value] : []
        );
        expect(new Set(created.map((post) => post.id)).size).toBe(1);
        const targetId = created[0]!.targets[0]!.id;
        expect(
          prepared.filter(
            (intent) =>
              intent.key === `publish-target:${targetId}` && intent.job !== null
          )
        ).toHaveLength(1);
        const another = yield* fixture;
        const otherPost = yield* posts.create({
          ...another,
          value: {
            ...another.value,
            externalSubmissionId: value.externalSubmissionId,
          },
        });
        expect(otherPost.id).not.toBe(created[0]!.id);
      }).pipe(Effect.provide(App))
    );
  });

  it.each([
    true,
    false,
  ])("keeps implicit dated submissions distinct from drafts on replay (draft first %s)", async (draftFirst) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const value = {
          ...setup.value,
          externalSubmissionId: crypto.randomUUID(),
          intent: draftFirst ? ("draft" as const) : undefined,
        };
        const original = yield* posts.create({ ...setup, value });
        expect(original.status).toBe(draftFirst ? "draft" : "scheduled");
        const replay = yield* posts.create({ ...setup, value });
        expect(replay.id).toBe(original.id);
        const changedIntent = yield* posts
          .create({
            ...setup,
            value: { ...value, intent: draftFirst ? undefined : "draft" },
          })
          .pipe(Effect.result);
        expect(changedIntent).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ConflictError", resource: "post" },
        });

        const sql = yield* SqlClient.SqlClient;
        const legacy = yield* requestFingerprint({
          ...value,
          intent: "draft",
          source: "api",
          submitForReview: false,
          replaceSelectedRevision: false,
        });
        yield* sql`UPDATE posts SET creation_fingerprint = ${legacy} WHERE id = ${original.id}`;
        const ambiguous = yield* posts
          .create({ ...setup, value })
          .pipe(Effect.result);
        expect(ambiguous).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ConflictError", resource: "post" },
        });
      }).pipe(Effect.provide(App))
    );
  });

  it("returns a conflict when a deleted post already owns the submission key", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const sql = yield* SqlClient.SqlClient;
        const value = {
          ...setup.value,
          externalSubmissionId: `deleted-${crypto.randomUUID()}`,
        };
        const first = yield* posts.create({ ...setup, value });
        yield* posts.remove(setup.workspaceId, first.id);
        const result = yield* posts.create({ ...setup, value }).pipe(
          Effect.match({
            onFailure: (error) => error._tag,
            onSuccess: () => "unexpected_success",
          })
        );
        expect(result).toBe("ConflictError");
        const retained = yield* sql<{
          deletedAt: Date | null;
          count: number;
        }>`SELECT deleted_at,
        (SELECT count(*)::integer FROM posts WHERE workspace_id = ${setup.workspaceId}
          AND external_submission_id = ${value.externalSubmissionId}) AS count FROM posts WHERE id = ${first.id}`;
        expect(retained[0]!.deletedAt).toBeInstanceOf(Date);
        expect(retained[0]!.count).toBe(1);
      }).pipe(Effect.provide(App))
    );
  });

  it("keeps a scheduled post scheduled and re-enqueues its job when a target is rescheduled", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const first = yield* posts.create(setup);
        const target = first.targets[0]!;
        const nextRunAt = new Date(Date.now() + 7_200_000).toISOString();
        const updated = yield* posts.updateTarget({
          workspaceId: setup.workspaceId,
          postId: first.id,
          targetId: target.id,
          scheduledAt: nextRunAt,
          actor: setup.actor,
        });
        expect(updated.scheduledAt).toBe(nextRunAt);
        const reloaded = yield* posts.get(setup.workspaceId, first.id);
        expect(reloaded.status).toBe("scheduled");
        const latest = prepared.findLast(
          (intent) => intent.key === `publish-target:${updated.id}`
        );
        expect(latest?.job?.runAt).toBe(Date.parse(nextRunAt));
        expect(reloaded.selectedRevisionId).not.toBe(first.selectedRevisionId);
        expect(latest?.job?.payload).toEqual({
          _tag: "PublishTarget",
          targetId: updated.id,
          revisionId: reloaded.selectedRevisionId,
        });
        yield* posts.publishNow({ ...setup, postId: first.id });
        const immediate = prepared.findLast(
          (intent) => intent.key === "publish-target:" + updated.id
        );
        expect(immediate?.job?.payload).toEqual(latest?.job?.payload);
        expect(immediate?.job?.id).not.toBe(latest?.job?.id);
      }).pipe(Effect.provide(App))
    );
  });
  it("protects imported remote receipts even when legacy attempt counters are empty", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const sql = yield* SqlClient.SqlClient;
        const post = yield* posts.create(setup);
        const target = post.targets[0]!;
        yield* sql`UPDATE post_targets SET status = 'failed', attempts = 0,
        provider_state = '{}'::jsonb, platform_post_id = 'imported_remote_receipt'
        WHERE id = ${target.id}`;
        const removed =
          yield* sql`DELETE FROM post_targets WHERE id = ${target.id}`.pipe(
            Effect.result
          );
        expect(removed._tag).toBe("Failure");
        const rebound =
          yield* sql`UPDATE post_targets SET group_id = 'changed_group' WHERE id = ${target.id}`.pipe(
            Effect.result
          );
        expect(rebound._tag).toBe("Failure");
        const persisted = yield* posts.get(setup.workspaceId, post.id);
        expect(persisted.targets[0]?.platformPostId).toBe(
          "imported_remote_receipt"
        );
      }).pipe(Effect.provide(App))
    );
  });
  it("saves newer drafts without changing the scheduled selection or target identity", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const sql = yield* SqlClient.SqlClient;
        const first = yield* posts.create(setup);
        const saved = yield* posts.update({
          ...setup,
          postId: first.id,
          value: {
            ...changed(setup.value, "New draft"),
            expectedDraftVersion: first.draftVersion,
          },
        });
        expect(saved.status).toBe("scheduled");
        expect(saved.targets).toEqual(first.targets);
        expect(saved.groups[0]?.segments[0]?.text).toBe("New draft");
        expect(saved.selectedGroups?.[0]?.segments[0]?.text).toBe(
          "Selected content"
        );
        expect(saved.hasUnselectedChanges).toBe(true);
        expect(saved.draftVersion).toBe(first.draftVersion! + 1);
        const snapshots = yield* sql<{
          content: unknown;
        }>`SELECT content FROM post_revisions
        WHERE id = ${first.selectedRevisionId}`;
        expect(snapshots[0]?.content).toEqual({ groups: first.groups });
        const stale = yield* posts
          .update({
            ...setup,
            postId: first.id,
            value: {
              ...changed(setup.value, "Stale edit"),
              expectedDraftVersion: first.draftVersion,
            },
          })
          .pipe(Effect.result);
        expect(stale._tag).toBe("Failure");
        expect((yield* posts.get(setup.workspaceId, first.id)).groups).toEqual(
          saved.groups
        );
      }).pipe(Effect.provide(App))
    );
  });

  it("allows exactly one optimistic write when two editors save the same draft version", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const first = yield* posts.create(setup);
        const outcomes = yield* Effect.all(
          ["First", "Second"].map((text) =>
            posts
              .update({
                ...setup,
                postId: first.id,
                value: {
                  ...changed(setup.value, text),
                  expectedDraftVersion: first.draftVersion,
                },
              })
              .pipe(Effect.result)
          ),
          { concurrency: 2 }
        );
        expect(
          outcomes.filter((result) => result._tag === "Success")
        ).toHaveLength(1);
        expect(
          outcomes.filter((result) => result._tag === "Failure")
        ).toHaveLength(1);
      }).pipe(Effect.provide(App))
    );
  });

  it("preserves published receipts and rejects plan replacement, global replay and unsafe retry", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const sql = yield* SqlClient.SqlClient;
        const first = yield* posts.create(setup);
        const checkpoint = {
          publishedSegmentIds: ["remote-1"],
          executionOutcome: { status: "PUBLISHED" },
        };
        yield* sql`UPDATE post_targets SET status = 'published', attempts = 1,
        platform_post_id = 'remote-1', platform_post_url = 'https://example.test/remote-1',
        provider_state = ${JSON.stringify(checkpoint)}::jsonb WHERE id = ${first.targets[0]!.id}`;
        yield* sql`UPDATE posts SET status = 'published' WHERE id = ${first.id}`;
        const saved = yield* posts.update({
          ...setup,
          postId: first.id,
          value: changed(setup.value, "After publication"),
        });
        expect(saved.status).toBe("published");
        expect(saved.targets[0]).toMatchObject({
          id: first.targets[0]!.id,
          platformPostId: "remote-1",
          attempts: 1,
        });
        const replacement = yield* posts
          .update({
            ...setup,
            postId: first.id,
            value: {
              ...changed(setup.value, "Must not replace"),
              replaceSelectedRevision: true,
            },
          })
          .pipe(Effect.result);
        expect(replacement._tag).toBe("Failure");
        const state = yield* sql<{
          providerState: unknown;
        }>`SELECT provider_state FROM post_targets WHERE id = ${first.targets[0]!.id}`;
        expect(state[0]?.providerState).toEqual(checkpoint);
        yield* sql`UPDATE post_targets SET status = 'failed', error = 'Unknown response' WHERE id = ${first.targets[0]!.id}`;
        yield* sql`UPDATE posts SET status = 'failed' WHERE id = ${first.id}`;
        const retry = yield* posts
          .retryTarget({
            workspaceId: setup.workspaceId,
            postId: first.id,
            targetId: first.targets[0]!.id,
          })
          .pipe(Effect.result);
        expect(retry._tag).toBe("Failure");
        const replay = yield* posts
          .publishNow({
            workspaceId: setup.workspaceId,
            postId: first.id,
            actor: setup.actor,
          })
          .pipe(Effect.result);
        expect(replay._tag).toBe("Failure");
      }).pipe(Effect.provide(App))
    );
  });

  it("retries and replaces definitely failed targets but blocks uncertain outcomes", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const sql = yield* SqlClient.SqlClient;
        const failTarget = (
          postId: string,
          targetId: string,
          retrySafe: boolean
        ) =>
          Effect.gen(function* () {
            yield* sql`UPDATE post_targets SET status = 'failed', attempts = 1,
              retry_safe = ${retrySafe}, error = 'Access token expired' WHERE id = ${targetId}`;
            yield* sql`UPDATE posts SET status = 'failed' WHERE id = ${postId}`;
          });
        const expired = yield* posts.create(setup);
        const expiredTarget = expired.targets[0]!;
        yield* failTarget(expired.id, expiredTarget.id, true);
        const retried = yield* posts.retryTarget({
          workspaceId: setup.workspaceId,
          postId: expired.id,
          targetId: expiredTarget.id,
        });
        expect(retried.status).toBe("pending");
        expect(
          prepared.findLast(
            (intent) => intent.key === "publish-target:" + expiredTarget.id
          )?.job?.payload
        ).toMatchObject({ revisionId: expired.selectedRevisionId });
        yield* failTarget(expired.id, expiredTarget.id, true);
        const replaced = yield* posts.update({
          ...setup,
          postId: expired.id,
          value: {
            ...changed(setup.value, "Fixed content"),
            intent: "schedule",
            replaceSelectedRevision: true,
          },
        });
        expect(replaced.status).toBe("scheduled");
        expect(replaced.targets[0]).toMatchObject({
          id: expiredTarget.id,
          status: "pending",
          error: null,
        });

        const uncertain = yield* posts.create(setup);
        const uncertainTarget = uncertain.targets[0]!;
        yield* failTarget(uncertain.id, uncertainTarget.id, false);
        const retry = yield* posts
          .retryTarget({
            workspaceId: setup.workspaceId,
            postId: uncertain.id,
            targetId: uncertainTarget.id,
          })
          .pipe(Effect.result);
        expect(retry._tag).toBe("Failure");
        const replacement = yield* posts
          .update({
            ...setup,
            postId: uncertain.id,
            value: { ...setup.value, replaceSelectedRevision: true },
          })
          .pipe(Effect.result);
        expect(replacement._tag).toBe("Failure");
      }).pipe(Effect.provide(App))
    );
  });
  it.each([
    "schedule",
    "publish_now",
  ] as const)("holds an owner's explicit %s review until the selected revision is approved", async (intent) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const reviews = yield* ReviewService;
        const value = {
          ...setup.value,
          intent,
          submitForReview: true,
          externalSubmissionId: crypto.randomUUID(),
          targets: setup.value.targets.map((target) => ({
            ...target,
            scheduledAt: intent === "schedule" ? target.scheduledAt : null,
          })),
        };
        const first = yield* posts.create({ ...setup, value });
        const target = first.targets[0]!;
        const deliveries = () =>
          prepared.filter(
            (entry) =>
              entry.key === "publish-target:" + target.id && entry.job !== null
          );
        expect(deliveries()).toHaveLength(0);
        expect(first.status).toBe("pending_review");
        const retry = yield* posts.create({ ...setup, value });
        expect(retry.id).toBe(first.id);
        const direct = yield* posts
          .publishNow({
            workspaceId: setup.workspaceId,
            postId: first.id,
            actor: setup.actor,
          })
          .pipe(Effect.result);
        expect(direct._tag).toBe("Failure");
        expect(deliveries()).toHaveLength(0);
        const review = yield* reviews.getForPost(setup.workspaceId, first.id);
        expect(review).toMatchObject({
          status: "pending",
          revisionId: first.selectedRevisionId,
        });
        const action = {
          workspaceId: setup.workspaceId,
          postId: first.id,
          memberId: setup.actor.memberId,
          role: setup.actor.role,
          action: {
            action: "approve" as const,
            expectedRevisionId: first.selectedRevisionId!,
          },
        };
        yield* reviews.act(action);
        expect((yield* reviews.act(action).pipe(Effect.result))._tag).toBe(
          "Failure"
        );
        expect(deliveries()).toHaveLength(1);
        expect(deliveries()[0]?.job?.payload).toMatchObject({
          revisionId: first.selectedRevisionId,
        });
        expect((yield* posts.create({ ...setup, value })).id).toBe(first.id);
        expect(deliveries()).toHaveLength(1);
      }).pipe(Effect.provide(App))
    );
  });
  it("holds dated bulk submissions and rejects ambiguous review delivery instructions", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const scheduled = { ...setup.value, submitForReview: true };
        const undated = scheduled.targets.map((target) => ({
          ...target,
          scheduledAt: null,
        }));
        for (const value of [
          { ...scheduled, intent: "draft" as const },
          { ...scheduled, intent: "publish_now" as const },
          { ...scheduled, targets: undated },
          { ...scheduled, targets: undated, intent: undefined },
        ]) {
          const result = yield* posts
            .create({ ...setup, value })
            .pipe(Effect.result);
          expect(result).toMatchObject({
            _tag: "Failure",
            failure: { _tag: "ConflictError", resource: "review" },
          });
        }
        const bulk = yield* posts.create({
          ...setup,
          value: { ...scheduled, intent: undefined },
        });
        expect(bulk.status).toBe("pending_review");
      }).pipe(Effect.provide(App))
    );
  });
  it("does not silently ignore a review request on an unselected edit or replace an active schedule", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const first = yield* posts.create(setup);
        const value = {
          ...setup.value,
          submitForReview: true,
          expectedDraftVersion: first.draftVersion,
        };
        const result = yield* posts
          .update({ ...setup, postId: first.id, value })
          .pipe(Effect.result);
        expect(result._tag).toBe("Failure");
        expect(
          (yield* posts.get(setup.workspaceId, first.id)).draftVersion
        ).toBe(first.draftVersion);
        const next = yield* posts.update({
          ...setup,
          postId: first.id,
          value: { ...value, replaceSelectedRevision: true },
        });
        expect(next.status).toBe("pending_review");
        expect(next.selectedRevisionId).not.toBe(first.selectedRevisionId);
        const intents = prepared.filter(
          (entry) => entry.key === "publish-target:" + first.targets[0]!.id
        );
        expect(intents.at(-1)?.job).toBeNull();
      }).pipe(Effect.provide(App))
    );
  });
  it("reviews the selected snapshot and requires renewed approval on explicit replacement", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const reviews = yield* ReviewService;
        const first = yield* posts.create({
          ...setup,
          actor: { ...setup.actor, role: "editor" },
        });
        const originalReview = yield* reviews.getForPost(
          setup.workspaceId,
          first.id
        );
        const draft = yield* posts.update({
          ...setup,
          postId: first.id,
          value: changed(setup.value, "Unselected draft"),
        });
        const approved = yield* reviews.act({
          workspaceId: setup.workspaceId,
          postId: first.id,
          memberId: setup.actor.memberId,
          role: setup.actor.role,
          action: { action: "approve" },
        });
        expect(approved.revisionId).toBe(first.selectedRevisionId);
        expect(approved.status).toBe("approved");
        expect(
          (yield* posts.get(setup.workspaceId, first.id)).selectedGroups
        ).toEqual(first.groups);
        const replacement = yield* posts.update({
          ...setup,
          postId: first.id,
          value: {
            ...changed(setup.value, "Replacement"),
            expectedDraftVersion: draft.draftVersion,
            replaceSelectedRevision: true,
          },
        });
        expect(replacement.targets[0]!.id).toBe(first.targets[0]!.id);
        expect(replacement.selectedRevisionId).toBe(
          replacement.draftRevisionId
        );
        expect(replacement.status).toBe("pending_review");
        const renewed = yield* reviews.getForPost(setup.workspaceId, first.id);
        expect(renewed?.revisionId).toBe(replacement.selectedRevisionId);
        expect(renewed?.contentFingerprint).not.toBe(
          originalReview?.contentFingerprint
        );
        const staleApproval = yield* reviews
          .act({
            workspaceId: setup.workspaceId,
            postId: first.id,
            memberId: setup.actor.memberId,
            role: setup.actor.role,
            action: {
              action: "approve",
              expectedRevisionId: first.selectedRevisionId!,
            },
          })
          .pipe(Effect.result);
        expect(staleApproval._tag).toBe("Failure");
        expect(
          (yield* reviews.getForPost(setup.workspaceId, first.id))?.status
        ).toBe("pending");
        const direct = yield* posts
          .publishNow({
            workspaceId: setup.workspaceId,
            postId: first.id,
            actor: setup.actor,
          })
          .pipe(Effect.result);
        expect(direct._tag).toBe("Failure");
      }).pipe(Effect.provide(App))
    );
  });
  it("allows sign-off-only approvers to resolve and comment, while denying authoring and withdrawal", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const setup = yield* fixture;
        const posts = yield* PostService;
        const reviews = yield* ReviewService;
        const first = yield* posts.create({
          ...setup,
          actor: { ...setup.actor, role: "editor" },
        });
        const approver = {
          workspaceId: setup.workspaceId,
          postId: first.id,
          memberId: setup.actor.memberId,
          role: "approver" as const,
        };
        const comment = yield* reviews.act({
          ...approver,
          action: { action: "comment", comment: "Ready to approve" },
        });
        expect(comment.status).toBe("pending");
        const withdraw = yield* reviews
          .act({ ...approver, action: { action: "withdraw" } })
          .pipe(Effect.result);
        expect(withdraw._tag).toBe("Failure");
        const submit = yield* reviews
          .act({ ...approver, action: { action: "submit" } })
          .pipe(Effect.result);
        expect(submit._tag).toBe("Failure");
        const create = yield* posts
          .create({ ...setup, actor: { ...setup.actor, role: "approver" } })
          .pipe(Effect.result);
        expect(create._tag).toBe("Failure");
        expect(
          (yield* reviews.act({ ...approver, action: { action: "approve" } }))
            .status
        ).toBe("approved");
      }).pipe(Effect.provide(App))
    );
  });
});

it("keeps Facebook Story settings in the selected revision and checks the stored asset before scheduling", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const setup = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      const posts = yield* PostService;
      const mediaId = makeId(MediaId);
      const target = setup.value.targets[0]!;
      const group = setup.value.groups[0]!;
      const settings = {
        platform: "FACEBOOK",
        values: { privacy: "PUBLIC", shareToStory: true },
      } as const;
      const value = {
        ...setup.value,
        targets: [{ ...target, settings }],
        groups: [
          { ...group, segments: [{ text: "", media: [{ id: mediaId }] }] },
        ],
      };
      yield* sql`UPDATE connections SET platform='FACEBOOK' WHERE id=${target.connectionId}`;
      const rejected = () =>
        posts.create({ ...setup, value }).pipe(Effect.flip);
      expect(yield* rejected()).toMatchObject({
        _tag: "ValidationError",
        issues: [{ path: "targets[0].settings.values.shareToStory" }],
      });
      yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,width,height,duration_seconds,status)
 VALUES (${mediaId},${setup.workspaceId},'story.mp4','https://example.test/story.mp4','video','video/mp4',500,1920,1080,61,'ready')`;
      expect(yield* rejected()).toMatchObject({ _tag: "ValidationError" });
      yield* sql`UPDATE media SET duration_seconds=60 WHERE id=${mediaId}`;
      expect(yield* rejected()).toMatchObject({ _tag: "ValidationError" });
      yield* sql`UPDATE media SET width=540,height=960 WHERE id=${mediaId}`;
      const selected = yield* posts.create({ ...setup, value });
      const reloaded = yield* posts.get(setup.workspaceId, selected.id);
      expect(reloaded.targets[0]?.settings).toEqual(settings);
      expect(reloaded.draftTargets[0]?.settings).toEqual(settings);
      const withCaption = {
        ...value,
        groups: [
          {
            ...group,
            segments: [{ text: "caption", media: [{ id: mediaId }] }],
          },
        ],
      };
      expect(
        yield* posts.create({ ...setup, value: withCaption }).pipe(Effect.flip)
      ).toMatchObject({ _tag: "ValidationError" });
    }).pipe(Effect.provide(App))
  );
});

it("stores pinned Bluesky references and languages in the selected revision and rejects unsupported reply restrictions", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const setup = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      const posts = yield* PostService;
      const target = setup.value.targets[0]!;
      const post = {
        uri: "at://did:plc:u5cwb2mwiv2bfq53cjufe6yn/app.bsky.feed.post/3k43tv4rft22g",
        cid: "bafyreig2fjxi3rptqdgylg7e5hmjl6mcke7rn2b6cugzlqq3i4zu6rq52q",
      };
      const settings = {
        platform: "BLUESKY",
        values: {
          card: {
            uri: "https://example.test",
            title: "Test",
            description: "Summary",
          },
          languages: ["hi", "en"],
          reference: {
            kind: "reply",
            post,
            root: {
              ...post,
              uri: post.uri.replace("3k43tv4rft22g", "original"),
            },
          },
        },
      } as const;
      yield* sql`UPDATE connections SET platform='BLUESKY' WHERE id=${target.connectionId}`;
      const value = { ...setup.value, targets: [{ ...target, settings }] };
      const photo = makeId(MediaId);
      yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status)
        VALUES (${photo},${setup.workspaceId},'fern.jpg','https://example.test/fern.jpg','image','image/jpeg',50,'ready')`;
      const thread = (text: string, media: { id: typeof photo }[] = []) => ({
        ...value,
        groups: [
          {
            ...value.groups[0]!,
            segments: [
              { text: "Root", media: [] },
              { text, media },
            ],
          },
        ],
      });
      const withPhoto = yield* posts
        .create({ ...setup, value: thread("", [{ id: photo }]) })
        .pipe(Effect.result);
      expect(withPhoto).toMatchObject({
        _tag: "Success",
        success: { status: "scheduled" },
      });
      const tooLong = thread("🌱".repeat(301));
      for (const invalid of [
        tooLong,
        { ...tooLong, intent: "draft" as const, submitForReview: true },
        thread("a" + "\u0301".repeat(1500)),
      ]) {
        const error = yield* posts
          .create({ ...setup, value: invalid })
          .pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "ValidationError",
          issues: expect.arrayContaining([
            expect.objectContaining({
              path: "targets[0].groupId",
              message: expect.stringContaining("Bluesky"),
            }),
          ]),
        });
      }
      yield* posts.create({ ...setup, value: { ...tooLong, intent: "draft" } });
      const selected = yield* posts.create({
        ...setup,
        value: thread("🌱".repeat(300)),
      });
      const reloaded = yield* posts.get(setup.workspaceId, selected.id);
      expect(reloaded.targets[0]?.settings).toEqual(settings);
      expect(reloaded.draftTargets[0]?.settings).toEqual(settings);
      const conflict = yield* posts
        .create({
          ...setup,
          value: {
            ...value,
            groups: [
              {
                ...value.groups[0]!,
                segments: [
                  { text: "Caption", media: [{ id: makeId(MediaId) }] },
                ],
              },
            ],
          },
        })
        .pipe(Effect.flip);
      expect(conflict).toMatchObject({
        _tag: "ValidationError",
        issues: expect.arrayContaining([
          expect.objectContaining({ path: "targets[0].settings.values.card" }),
        ]),
      });
      const failure = yield* posts
        .create({
          ...setup,
          value: {
            ...value,
            targets: [
              {
                ...target,
                settings: { ...settings, values: { replyDisabled: true } },
              },
            ],
          },
        })
        .pipe(Effect.flip);
      expect(failure).toMatchObject({
        _tag: "ValidationError",
        issues: [{ path: "targets[0].settings.values.replyDisabled" }],
      });
    }).pipe(Effect.provide(App))
  );
});

it("preserves the Threads audience, topic and preview on a scheduled revision and rejects a media preview", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const setup = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      const posts = yield* PostService;
      const target = setup.value.targets[0]!;
      const settings = {
        platform: "THREADS",
        values: {
          replyControl: "mentioned",
          topicTag: "City art",
          previewLink: "https://example.test/city",
        },
      } as const;
      yield* sql`UPDATE connections SET platform='THREADS' WHERE id=${target.connectionId}`;
      const value = { ...setup.value, targets: [{ ...target, settings }] };
      const selected = yield* posts.create({ ...setup, value });
      const saved = yield* posts.get(setup.workspaceId, selected.id);
      expect(saved.targets[0]?.settings).toEqual(settings);
      expect(saved.draftTargets[0]?.settings).toEqual(settings);
      const invalid = yield* posts
        .create({
          ...setup,
          value: {
            ...value,
            groups: [
              {
                ...value.groups[0]!,
                segments: [
                  { text: "Caption", media: [{ id: makeId(MediaId) }] },
                ],
              },
            ],
          },
        })
        .pipe(Effect.flip);
      expect(invalid).toMatchObject({
        _tag: "ValidationError",
        issues: expect.arrayContaining([
          expect.objectContaining({
            path: "targets[0].settings.values.previewLink",
          }),
        ]),
      });
    }).pipe(Effect.provide(App))
  );
});

it("checks every X attachment before review and scheduling, including Article covers", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const setup = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      const posts = yield* PostService;
      const target = setup.value.targets[0]!;
      const image = makeId(MediaId);
      const gif = makeId(MediaId);
      const video = makeId(MediaId);
      const other = yield* fixture;
      const foreign = makeId(MediaId);
      yield* sql`UPDATE connections SET platform='TWITTER' WHERE id=${target.connectionId}`;
      yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status)
      VALUES (${image},${setup.workspaceId},${image},'https://example.test/image','image','image/jpeg',500,'ready'),
      (${gif},${setup.workspaceId},${gif},'https://example.test/animation','image','image/gif',500,'ready'),
      (${video},${setup.workspaceId},${video},'https://example.test/movie','video','video/mp4',500,'ready'),
      (${foreign},${other.workspaceId},${foreign},'https://example.test/private','image','image/jpeg',500,'ready')`;
      const write = (
        ids: string[],
        article = false
      ): typeof PostWrite.Type => ({
        ...setup.value,
        targets: [
          {
            ...target,
            settings: {
              platform: "TWITTER",
              values: {
                replyRestriction: "everyone",
                ...(article
                  ? { format: "article" as const, articleTitle: "News" }
                  : {}),
              },
            },
          },
        ],
        groups: [
          {
            ...setup.value.groups[0]!,
            segments: [
              ...(article ? [] : [{ text: "Opening", media: [] }]),
              { text: "Details", media: ids.map((id) => ({ id })) },
            ],
          },
        ],
      });
      const before = prepared.length;
      for (const [value, reason] of [
        [write([gif, image]), "animated GIF"],
        [write([image, video]), "mixing videos"],
        [write([video], true), "cover image"],
        [write([foreign]), "ready"],
        [write([makeId(MediaId)]), "ready"],
      ] as const) {
        for (const submitForReview of [true, false]) {
          const failure = yield* posts
            .create({ ...setup, value: { ...value, submitForReview } })
            .pipe(Effect.flip);
          expect(failure).toMatchObject({
            _tag: "ValidationError",
            issues: expect.arrayContaining([
              expect.objectContaining({
                message: expect.stringContaining(reason),
              }),
            ]),
          });
        }
      }
      expect(prepared).toHaveLength(before);
      const draft = yield* posts.create({
        ...setup,
        value: { ...write([image, video]), intent: "draft" },
      });
      expect(draft.status).toBe("draft");
      const selected = yield* posts.create({ ...setup, value: write([image]) });
      expect(selected.status).toBe("scheduled");
    }).pipe(Effect.provide(App))
  );
});

it("keeps the YouTube category and disclosures on the scheduled revision when the draft changes", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const setup = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      const posts = yield* PostService;
      const target = setup.value.targets[0]!;
      const id = makeId(MediaId);
      yield* sql`UPDATE connections SET platform='YOUTUBE' WHERE id=${target.connectionId}`;
      yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status)
        VALUES (${id},${setup.workspaceId},${id},'https://example.test/video.mp4','video','video/mp4',500,'ready')`;
      const values = {
        privacy: "PRIVATE",
        madeForKids: false,
        containsSyntheticMedia: true,
        hasPaidProductPlacement: true,
      } as const;
      const settings = {
        platform: "YOUTUBE",
        values: { ...values, category: { id: "27", regionCode: "US" } },
      } as const;
      const value = {
        ...setup.value,
        groups: [
          {
            ...setup.value.groups[0]!,
            segments: [
              {
                text: "Description",
                title: "Video",
                tags: ["Film"],
                media: [{ id }],
              },
            ],
          },
        ],
        targets: [{ ...target, settings }],
      };
      const image = makeId(MediaId);
      yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status)
        VALUES (${image},${setup.workspaceId},${image},'https://example.test/img.jpg','image','image/jpeg',500,'ready')`;
      for (const ref of [image, makeId(MediaId)]) {
        const invalid = {
          ...value,
          groups: [
            {
              ...value.groups[0]!,
              segments: [{ text: "Description", media: [{ id: ref }] }],
            },
          ],
        };
        for (const intent of ["schedule", "publish_now"] as const) {
          const rejected = yield* posts
            .create({
              ...setup,
              value: {
                ...invalid,
                intent,
                submitForReview: intent === "schedule",
                targets: [
                  {
                    ...target,
                    settings,
                    scheduledAt:
                      intent === "schedule" ? target.scheduledAt : null,
                  },
                ],
              },
            })
            .pipe(Effect.flip);
          expect(rejected).toMatchObject({
            _tag: "ValidationError",
            issues: expect.arrayContaining([
              expect.objectContaining({
                message: expect.stringContaining("one video"),
              }),
            ]),
          });
        }
      }
      const selected = yield* posts.create({ ...setup, value });
      const cleared = { platform: "YOUTUBE", values } as const;
      yield* posts.update({
        ...setup,
        postId: selected.id,
        value: {
          ...value,
          intent: "draft",
          expectedDraftVersion: selected.draftVersion,
          targets: [{ ...target, settings: cleared }],
        },
      });
      const saved = yield* posts.get(setup.workspaceId, selected.id);
      expect(saved.targets[0]?.settings).toEqual(settings);
      expect(saved.draftTargets[0]?.settings).toEqual(cleared);
    }).pipe(Effect.provide(App))
  );
});

it("validates cover references against workspace media before scheduling and reloads both cover choices", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const setup = yield* fixture;
      const other = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      const posts = yield* PostService;
      const video = makeId(MediaId);
      const image = makeId(MediaId);
      const foreign = makeId(MediaId);
      yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,duration_seconds,status)
    VALUES (${video},${setup.workspaceId},'cover-video.mp4','https://example.test/video.mp4','video','video/mp4',76800,3,'ready'),
    (${image},${setup.workspaceId},'cover-local.jpg','https://example.test/local.jpg','image','image/jpeg',50,NULL,'ready'),
    (${foreign},${other.workspaceId},'cover-other.jpg','https://example.test/other.jpg','image','image/jpeg',50,NULL,'ready')`;
      const submit = (reference: {
        id: string;
        thumbnailTimestamp?: number;
        thumbnailMediaId?: string;
      }) =>
        posts.create({
          ...setup,
          value: {
            ...setup.value,
            groups: [
              {
                ...setup.value.groups[0]!,
                segments: [{ text: "Video", media: [reference] }],
              },
            ],
          },
        });
      for (const reference of [
        { id: video, thumbnailTimestamp: 3 },
        { id: video, thumbnailTimestamp: -1 },
        { id: image, thumbnailTimestamp: 0 },
        { id: video, thumbnailMediaId: foreign },
        { id: video, thumbnailMediaId: video },
        { id: video, thumbnailMediaId: makeId(MediaId) },
      ]) {
        expect(yield* submit(reference).pipe(Effect.flip)).toMatchObject({
          _tag: "ValidationError",
          issues: [{ path: "groups[0].segments[0].media[0]" }],
        });
      }
      const valid = {
        id: video,
        thumbnailTimestamp: 0,
        thumbnailMediaId: image,
      };
      const selected = yield* submit(valid);
      expect(
        (yield* posts.get(setup.workspaceId, selected.id)).selectedGroups?.[0]
          ?.segments[0]?.media
      ).toEqual([valid]);
      yield* sql`UPDATE media SET deleted_at=now() WHERE id=${image}`;
      expect(yield* submit(valid).pipe(Effect.flip)).toMatchObject({
        _tag: "ValidationError",
      });
    }).pipe(Effect.provide(App))
  );
});

it("validates all Facebook attachments in the workspace before review or delivery", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const setup = yield* fixture;
      const other = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      const posts = yield* PostService;
      const target = setup.value.targets[0]!;
      const photo = makeId(MediaId);
      const video = makeId(MediaId);
      const foreign = makeId(MediaId);
      yield* sql`UPDATE connections SET platform='FACEBOOK' WHERE id=${target.connectionId}`;
      yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status) VALUES
    (${photo},${setup.workspaceId},${photo},'https://example.test/p.jpg','image','image/jpeg',50,'ready'),
    (${video},${setup.workspaceId},${video},'https://example.test/v.mp4','video','video/mp4',500,'ready'),
    (${foreign},${other.workspaceId},${foreign},'https://example.test/f.jpg','image','image/jpeg',50,'ready')`;
      const submit = (
        ids: string[],
        intent: "draft" | "schedule" | "publish_now",
        submitForReview = false
      ) =>
        posts.create({
          ...setup,
          value: {
            intent,
            submitForReview,
            targets: [
              {
                ...target,
                scheduledAt: intent === "schedule" ? target.scheduledAt : null,
                settings: {
                  platform: "FACEBOOK",
                  values: { privacy: "PUBLIC" },
                },
              },
            ],
            groups: [
              {
                ...setup.value.groups[0]!,
                segments: [
                  { text: "Page post", media: ids.map((id) => ({ id })) },
                ],
              },
            ],
          },
        });
      yield* submit([photo, video], "draft");
      for (const ids of [
        [photo, video],
        [video, video],
        [photo, foreign],
        new Array<string>(11).fill(photo),
      ]) {
        expect(yield* submit(ids, "schedule").pipe(Effect.flip)).toMatchObject({
          _tag: "ValidationError",
          issues: [{ path: "targets[0].groupId" }],
        });
      }
      expect(
        yield* submit([photo, video], "publish_now", true).pipe(Effect.flip)
      ).toMatchObject({ _tag: "ValidationError" });
      yield* submit([video], "schedule");
      yield* submit([photo], "schedule");
      yield* sql`UPDATE media SET deleted_at=now() WHERE id=${photo}`;
      expect(
        yield* submit([photo], "schedule").pipe(Effect.flip)
      ).toMatchObject({ _tag: "ValidationError" });
    }).pipe(Effect.provide(App))
  );
});

it("validates every Threads segment before selecting a revision", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const setup = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      const posts = yield* PostService;
      const target = setup.value.targets[0]!;
      yield* sql`UPDATE connections SET platform='THREADS' WHERE id=${target.connectionId}`;
      const image = makeId(MediaId);
      const video = makeId(MediaId);
      const doc = makeId(MediaId);
      yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status) VALUES
    (${image},${setup.workspaceId},${image},'https://example.test/a.jpg','image','image/jpeg',50,'ready'),
    (${video},${setup.workspaceId},${video},'https://example.test/v.mp4','video','video/mp4',50,'ready'),
    (${doc},${setup.workspaceId},${doc},'https://example.test/d.pdf','document','application/pdf',50,'ready')`;
      const submit = (
        text: string,
        ids: string[],
        intent: "draft" | "schedule" | "publish_now" = "schedule"
      ) =>
        posts.create({
          ...setup,
          value: {
            intent,
            submitForReview: intent === "publish_now",
            targets: [
              {
                ...target,
                scheduledAt: intent === "schedule" ? target.scheduledAt : null,
                settings: {
                  platform: "THREADS",
                  values: { replyControl: "everyone" },
                },
              },
            ],
            groups: [
              {
                ...setup.value.groups[0]!,
                segments: [
                  { text: "Root", media: [{ id: image }] },
                  { text, media: ids.map((id) => ({ id })) },
                ],
              },
            ],
          },
        });
      const carousel = Array.from({ length: 20 }, (_, i) =>
        i % 2 ? image : video
      );
      yield* submit("", carousel);
      yield* submit("", [doc], "draft");
      for (const bad of [
        submit("", [...carousel, image]),
        submit("", [doc], "publish_now"),
        submit("   ", []),
        submit("x".repeat(501), []),
        submit("reply", [makeId(MediaId)]),
      ]) {
        expect(yield* bad.pipe(Effect.flip)).toMatchObject({
          _tag: "ValidationError",
          issues: [
            {
              path: "targets[0].groupId",
              message: expect.stringContaining("Post 2"),
            },
          ],
        });
      }
    }).pipe(Effect.provide(App))
  );
});

it("validates the selected Farcaster cast before review or scheduling while preserving drafts", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const setup = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      const posts = yield* PostService;
      const target = setup.value.targets[0]!;
      const settings = {
        platform: "FARCASTER",
        values: { channelId: "garden" },
      } as const;
      yield* sql`UPDATE connections SET platform='FARCASTER' WHERE id=${target.connectionId}`;
      const image = makeId(MediaId);
      const insecure = makeId(MediaId);
      yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status)
 VALUES (${image},${setup.workspaceId},'leaf.jpg','https://example.test/leaf.jpg','image','image/jpeg',50,'ready'),
 (${insecure},${setup.workspaceId},'leaf2.jpg','http://example.test/leaf2.jpg','image','image/jpeg',50,'ready')`;
      const cast = (text: string, media: { id: typeof image }[] = []) => ({
        ...setup.value,
        targets: [{ ...target, settings }],
        groups: [{ ...setup.value.groups[0]!, segments: [{ text, media }] }],
      });
      const thread = cast("First");
      const group = thread.groups[0]!;
      const rejectedThread = yield* posts
        .create({
          ...setup,
          value: {
            ...thread,
            intent: "draft",
            submitForReview: true,
            groups: [
              {
                ...group,
                segments: [...group.segments, { text: "Next", media: [] }],
              },
            ],
          },
        })
        .pipe(Effect.flip);
      expect(rejectedThread).toMatchObject({
        _tag: "ValidationError",
        issues: expect.arrayContaining([
          expect.objectContaining({
            path: "targets[0].groupId",
            message: expect.stringContaining("single post"),
          }),
        ]),
      });
      const long = cast("🌱".repeat(81));
      for (const value of [
        long,
        { ...long, intent: "draft" as const, submitForReview: true },
        cast("Media", [{ id: insecure }]),
        cast("Missing", [{ id: makeId(MediaId) }]),
      ]) {
        const error = yield* posts
          .create({ ...setup, value })
          .pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "ValidationError",
          issues: expect.arrayContaining([
            expect.objectContaining({
              path: "targets[0].groupId",
              message: expect.stringContaining("Farcaster"),
            }),
          ]),
        });
      }
      yield* posts.create({ ...setup, value: { ...long, intent: "draft" } });
      for (const value of [cast("🌱".repeat(80)), cast("", [{ id: image }])]) {
        const selected = yield* posts.create({ ...setup, value });
        const saved = yield* posts.get(setup.workspaceId, selected.id);
        expect(saved.status).toBe("scheduled");
        expect(saved.targets[0]?.settings).toEqual(settings);
        expect(saved.draftTargets[0]?.settings).toEqual(settings);
      }
    }).pipe(Effect.provide(App))
  );
});
