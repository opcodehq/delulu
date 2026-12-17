import axios from "axios";
import { Effect, Layer } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { ConnectionStore } from "../../services/connection-store";
import type { PublishContext } from "../../types";
import { blueskyPublisher } from "./publish";
import { blueskyRules } from "./rules";

const createRecord =
  vi.fn<(url: string, body: unknown) => Promise<{ data: unknown }>>();
vi.mock("./transport", () => ({
  openSession: () =>
    Effect.succeed({
      async fetchHandler(url: string, init: RequestInit) {
        if (url.endsWith(".uploadBlob")) {
          return fetch(url, init);
        }
        const { data } = await createRecord(url, JSON.parse(String(init.body)));
        return Response.json(data);
      },
    }),
}));

const did = "did:plc:abcdefghijklmnopqrstuvwx";
const targetFor = (segmentCount: number) => ({
  postId: "post",
  connectionId: "bsky",
  profileId: did,
  segmentCount,
});
const ref = (n: number) => ({
  uri: `at://${did}/app.bsky.feed.post/key${n}`,
  cid: `cid${n}`,
});
const store = Layer.succeed(
  ConnectionStore,
  ConnectionStore.of({
    getSocialProviderWithDecryptedTokens: () =>
      Effect.succeed({
        _id: "bsky",
        profileId: did,
        socialType: "BLUESKY",
        username: "writer.bsky.social",
        accessToken: "access",
        refreshToken: "refresh",
      }),
    updateSocialProvider: () => Effect.void,
  })
);
const context = (...texts: string[]): PublishContext => ({
  socialProviderId: "bsky",
  content: {
    socialProviderId: "bsky",
    postId: "post",
    content: texts.map((text, order) => ({
      order,
      name: "Post",
      text,
      tags: [],
      media: [],
    })),
  },
  persistProviderState: vi.fn().mockResolvedValue(undefined),
});
const run = (ctx: PublishContext) =>
  Effect.runPromise(blueskyPublisher.publish(ctx).pipe(Effect.provide(store)));
afterEach(() => {
  createRecord.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("keeps the first root and the immediately preceding parent after a restart", async () => {
  const ctx = context("one", "two", "three");
  ctx.providerState = { blueskyReceipts: [ref(1), ref(2)] };
  const create = createRecord.mockResolvedValue({ data: ref(3) });
  expect(await run(ctx)).toMatchObject({
    platformPostId: ref(1).uri,
    platformPostUrl: `https://bsky.app/profile/${did}/post/key1`,
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0][1]).toMatchObject({
    record: { text: "three", reply: { root: ref(1), parent: ref(2) } },
  });
  expect(ctx.persistProviderState).toHaveBeenLastCalledWith({
    blueskyTarget: targetFor(3),
    blueskyReceipts: [ref(1), ref(2), ref(3)],
  });
});
it("rejects a repeated record URI before checkpointing another segment", async () => {
  const ctx = context("one", "two", "three");
  ctx.providerState = { blueskyReceipts: [ref(1)] };
  createRecord.mockResolvedValue({ data: { ...ref(1), cid: "changed" } });
  await expect(run(ctx)).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
  expect(createRecord).toHaveBeenCalledTimes(1);
  expect(ctx.persistProviderState).toHaveBeenLastCalledWith(
    {
      blueskyTarget: targetFor(3),
      blueskyCreating: true,
      blueskyReceipts: [ref(1)],
    },
    { beforePublishTo: did }
  );
  ctx.providerState = { blueskyReceipts: [ref(1), ref(1)] };
  await expect(run(ctx)).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
  expect(createRecord).toHaveBeenCalledTimes(1);
});

it("never repeats a create after a lost response", async () => {
  const ctx = context("one", "two");
  ctx.persistProviderState = async (state) => {
    ctx.providerState = state;
  };
  const create = createRecord
    .mockResolvedValueOnce({ data: ref(1) })
    .mockRejectedValue(new Error("offline"));
  await expect(run(ctx)).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
  expect(ctx.providerState).toMatchObject({
    blueskyCreating: true,
    blueskyReceipts: [ref(1)],
  });
  await expect(run(ctx)).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
  expect(create).toHaveBeenCalledTimes(2);
});
it("resolves mentions once and counts UTF-8 offsets without overlapping emails or links", async () => {
  const ctx = context(
    "🌱 @alice.example @alice.example help@example.org https://example.com/@alice.example."
  );
  const resolve = vi.spyOn(axios, "get").mockResolvedValue({ data: { did } });
  const post = createRecord.mockResolvedValue({ data: ref(1) });
  await run(ctx);
  expect(resolve).toHaveBeenCalledTimes(1);
  const record = (post.mock.calls[0][1] as { record: { facets: unknown[] } })
    .record;
  expect(record.facets).toHaveLength(3);
  expect(record.facets[0]).toMatchObject({
    index: { byteStart: 5, byteEnd: 19 },
    features: [{ did }],
  });
  expect(record.facets[2]).toMatchObject({
    features: [{ uri: "https://example.com/@alice.example" }],
  });
});
it("does not emit a mention when a handle cannot be resolved", async () => {
  vi.spyOn(axios, "get").mockRejectedValue({ response: { status: 400 } });
  const post = createRecord.mockResolvedValue({ data: ref(1) });
  await run(context("Hello @unknown.example"));
  expect(post.mock.calls[0][1]).not.toHaveProperty("record.facets");
});
it.each([
  ["IMAGE", false],
  ["VIDEO", false],
  ["IMAGE", true],
  ["VIDEO", true],
] as const)("uploads %s with its own alt text (quote %s)", async (mediaType, quote) => {
  const ctx = quote ? referenced("quote") : context("Caption");
  ctx.content.content = ctx.content.content.slice(0, 1);
  const mimeType = mediaType === "VIDEO" ? "video/mp4" : "image/png";
  ctx.content.content[0].media = [
    { mediaType, url: "https://media.test/file", altText: "Green fern" },
  ];
  const blob = { $type: "blob", ref: { $link: "cid" }, mimeType, size: 4 };
  const fetcher = vi.fn();
  if (quote) {
    fetcher.mockResolvedValueOnce(view());
  }
  fetcher
    .mockResolvedValueOnce(
      new Response("data", {
        headers: { "content-type": mimeType, "content-length": "4" },
      })
    )
    .mockResolvedValueOnce(Response.json({ blob }));
  vi.stubGlobal("fetch", fetcher);
  const post = createRecord.mockResolvedValue({ data: ref(1) });
  await run(ctx);
  if (quote) {
    expect(post.mock.calls[0][1]).toMatchObject({
      record: {
        embed: {
          $type: "app.bsky.embed.recordWithMedia",
          record: { $type: "app.bsky.embed.record", record: quoted },
        },
      },
    });
  }
  expect(post.mock.calls.at(-1)?.[1]).toHaveProperty(
    quote ? "record.embed.media" : "record.embed",
    mediaType === "VIDEO"
      ? { $type: "app.bsky.embed.video", video: blob, alt: "Green fern" }
      : {
          $type: "app.bsky.embed.images",
          images: [{ image: blob, alt: "Green fern" }],
        }
  );
});
it("preflights all segments before publishing the root", async () => {
  const create = createRecord.mockResolvedValue({ data: ref(1) });
  await expect(run(context("root", "a".repeat(301)))).rejects.toMatchObject({
    code: "INVALID_MEDIA",
  });
  expect(create).not.toHaveBeenCalled();
  expect(
    blueskyRules.validate({ text: "🌱".repeat(300), media: [] }).valid
  ).toBe(true);
});
it.each([
  { cid: "cid", uri: "at://did:plc:other/app.bsky.feed.post/1" },
  { uri: ref(1).uri },
  {},
])("requires a bound record receipt %j", async (data) => {
  createRecord.mockResolvedValue({ data });
  await expect(run(context("one"))).rejects.toMatchObject({
    code: "AMBIGUOUS_PUBLISH",
  });
});

it("keeps unsupported reply restrictions from silently publishing an unrestricted post", async () => {
  const ctx = context("Message");
  ctx.content.providerSettings = {
    type: "BLUESKY",
    socialProviderId: "bsky",
    settings: { replyDisabled: true },
  };
  const post = createRecord.mockRejectedValue(new Error("unexpected"));
  await expect(run(ctx)).rejects.toMatchObject({ code: "PUBLISH_REJECTED" });
  expect(post).not.toHaveBeenCalled();
});
it.each([
  "image/png",
  "video/quicktime",
  "video/mp4",
])("rejects incompatible or oversized video %s before uploading", async (type) => {
  const ctx = context("Message");
  ctx.content.content[0].media = [
    { mediaType: "VIDEO", url: "https://media.test/file" },
  ];
  const fetcher = vi.fn().mockResolvedValueOnce(
    new Response("data", {
      headers: {
        "content-type": type,
        "content-length": type === "video/mp4" ? "300000001" : "4",
      },
    })
  );
  vi.stubGlobal("fetch", fetcher);
  await expect(run(ctx)).rejects.toMatchObject({ code: "INVALID_MEDIA" });
  expect(fetcher).toHaveBeenCalledOnce();
});
it("retains confirmed segments when the next media request fails", async () => {
  const ctx = context("one", "two");
  ctx.content.content[1].media = [
    { mediaType: "IMAGE", url: "https://media.test/file" },
  ];
  ctx.persistProviderState = async (state) => {
    ctx.providerState = state;
  };
  const post = createRecord
    .mockResolvedValueOnce({ data: ref(1) })
    .mockResolvedValueOnce({ data: ref(2) });
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(
        new Response("data", {
          headers: { "content-type": "image/jpeg", "content-length": "4" },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          blob: {
            $type: "blob",
            ref: { $link: "cid" },
            size: 4,
            mimeType: "image/jpeg",
          },
        })
      )
  );
  await expect(run(ctx)).rejects.toMatchObject({ retryable: true });
  expect(ctx.providerState).toEqual({
    blueskyTarget: targetFor(2),
    blueskyReceipts: [ref(1)],
  });
  await run(ctx);
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][1]).toMatchObject({
    record: { text: "two", reply: { parent: ref(1), root: ref(1) } },
  });
});

it("reopens media once for a DPoP challenge without repeating the post", async () => {
  const ctx = context("photo");
  ctx.content.content[0].media = [
    { mediaType: "IMAGE", url: "https://media.test/file" },
  ];
  const source = () =>
    new Response("data", {
      headers: { "content-type": "image/png", "content-length": "4" },
    });
  const challenge = new Response(null, {
    status: 401,
    headers: {
      "dpop-nonce": "new",
      "www-authenticate": 'DPoP error="use_dpop_nonce"',
    },
  });
  const blob = {
    $type: "blob",
    ref: { $link: "cid" },
    mimeType: "image/png",
    size: 4,
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(source())
    .mockResolvedValueOnce(challenge)
    .mockResolvedValueOnce(source())
    .mockResolvedValueOnce(Response.json({ blob }));
  vi.stubGlobal("fetch", fetcher);
  createRecord.mockResolvedValueOnce({ data: ref(1) });
  await run(ctx);
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(fetcher.mock.calls[1][1].body).not.toBe(fetcher.mock.calls[3][1].body);
  expect(createRecord).toHaveBeenCalledOnce();
});

it("carries language tags across all Bluesky thread records", async () => {
  const ctx = context("hello", "नमस्ते");
  ctx.content.providerSettings = {
    type: "BLUESKY",
    socialProviderId: "bsky",
    settings: { languages: ["en", "hi", "pt-br"] },
  };
  createRecord
    .mockResolvedValueOnce({ data: ref(1) })
    .mockResolvedValueOnce({ data: ref(2) });
  await run(ctx);
  expect(createRecord).toHaveBeenCalledTimes(2);
  for (const [, body] of createRecord.mock.calls) {
    expect(body).toMatchObject({ record: { langs: ["en", "hi", "pt-BR"] } });
  }
});
it.each(
  [["en", "EN"], ["pt_BR"], ["en", "hi", "sv", "de"], []].map((languages) => ({
    languages,
  }))
)("rejects invalid language tags before sending $languages", async ({
  languages,
}) => {
  const ctx = context("hello");
  ctx.content.providerSettings = {
    type: "BLUESKY",
    socialProviderId: "bsky",
    settings: { languages },
  };
  await expect(run(ctx)).rejects.toMatchObject({ code: "PUBLISH_REJECTED" });
  expect(createRecord).not.toHaveBeenCalled();
});

const quoted = {
  uri: "at://did:plc:u5cwb2mwiv2bfq53cjufe6yn/app.bsky.feed.post/3k43tv4rft22g",
  cid: "bafyreig2fjxi3rptqdgylg7e5hmjl6mcke7rn2b6cugzlqq3i4zu6rq52q",
};
const original = {
  ...quoted,
  uri: quoted.uri.replace("3k43tv4rft22g", "original"),
};
const view = (post = quoted) =>
  Response.json({
    posts: [
      {
        ...post,
        author: { did: quoted.uri.split("/")[2], handle: "author.example" },
        record: {
          $type: "app.bsky.feed.post",
          text: "Original",
          reply: { root: original },
        },
      },
    ],
  });
function referenced(kind: "quote" | "reply") {
  const ctx = context("one", "two");
  ctx.content.providerSettings = {
    type: "BLUESKY",
    socialProviderId: "bsky",
    settings: { reference: { kind, post: quoted, root: original } },
  };
  return ctx;
}

it("quotes a pinned post on the first segment only", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(view());
  vi.stubGlobal("fetch", fetcher);
  createRecord
    .mockResolvedValueOnce({ data: ref(1) })
    .mockResolvedValueOnce({ data: ref(2) });
  await run(referenced("quote"));
  expect(fetcher).toHaveBeenCalledOnce();
  expect(createRecord.mock.calls[0][1]).toMatchObject({
    record: { embed: { $type: "app.bsky.embed.record", record: quoted } },
  });
  expect(createRecord.mock.calls[1][1]).not.toHaveProperty("record.embed");
  expect(createRecord.mock.calls[1][1]).toMatchObject({
    record: { reply: { root: ref(1), parent: ref(1) } },
  });
});
it("keeps the external thread root when resuming a reply without re-resolving the parent", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(view());
  vi.stubGlobal("fetch", fetcher);
  createRecord
    .mockResolvedValueOnce({ data: ref(1) })
    .mockResolvedValueOnce({ data: ref(2) });
  const ctx = referenced("reply");
  ctx.content.content.pop();
  await run(ctx);
  expect(createRecord.mock.calls[0][1]).toMatchObject({
    record: { reply: { root: original, parent: quoted } },
  });
  const restart = referenced("reply");
  restart.providerState = { blueskyReceipts: [ref(1)] };
  await run(restart);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(createRecord.mock.calls[1][1]).toMatchObject({
    record: { reply: { root: original, parent: ref(1) } },
  });
});
it.each([
  [
    "edited",
    () =>
      view({
        ...quoted,
        cid: "bafyreih2fjxi3rptqdgylg7e5hmjl6mcke7rn2b6cugzlqq3i4zu6rq52q",
      }),
  ],
  ["deleted", () => Response.json({ posts: [] })],
  ["rate limit", () => new Response(null, { status: 429 })],
] as const)("does not upload or create when the pinned post is unavailable (%s)", async (label, response) => {
  const ctx = referenced("quote");
  ctx.content.content[0].media = [
    { mediaType: "IMAGE", url: "https://media.test/file" },
  ];
  const fetcher = vi.fn().mockResolvedValueOnce(response());
  vi.stubGlobal("fetch", fetcher);
  await expect(run(ctx)).rejects.toMatchObject({
    retryable: label === "rate limit",
  });
  expect(createRecord).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledOnce();
  expect(String(fetcher.mock.calls[0][0])).toContain(
    "public.api.bsky.app/xrpc/app.bsky.feed.getPosts"
  );
});

it("indexes Unicode tags without punctuation or overlapping URL fragments", async () => {
  const post = createRecord.mockResolvedValue({ data: ref(1) });
  await run(
    context("🌱 #café！ ＃猫。 https://example.org/#sky #123 #... x#y")
  );
  expect(post.mock.calls[0][1]).toHaveProperty("record.facets", [
    {
      index: { byteStart: 5, byteEnd: 11 },
      features: [{ $type: "app.bsky.richtext.facet#tag", tag: "café" }],
    },
    {
      index: { byteStart: 15, byteEnd: 21 },
      features: [{ $type: "app.bsky.richtext.facet#tag", tag: "猫" }],
    },
    {
      index: { byteStart: 25, byteEnd: 49 },
      features: [
        {
          $type: "app.bsky.richtext.facet#link",
          uri: "https://example.org/#sky",
        },
      ],
    },
  ]);
});

it("limits tag bytes and graphemes independently without dropping post text", async () => {
  const tag = "e\u0301".repeat(64);
  const text = `#${tag} #${tag}a #${"e" + "\u0301".repeat(320)}`;
  const post = createRecord.mockResolvedValue({ data: ref(1) });
  await run(context(text));
  expect(post.mock.calls[0][1]).toMatchObject({
    record: { text, facets: [{ features: [{ tag }] }] },
  });
});

const card = { uri: "https://example.test/page", title: "Read more" };
it("attaches an authored card only to the first quote without fetching its URL", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(view());
  vi.stubGlobal("fetch", fetcher);
  const ctx = context("one", "two");
  ctx.content.providerSettings = {
    type: "BLUESKY",
    socialProviderId: "bsky",
    settings: {
      card,
      reference: { kind: "quote", post: quoted, root: original },
    },
  };
  createRecord
    .mockResolvedValueOnce({ data: ref(1) })
    .mockResolvedValueOnce({ data: ref(2) });
  await run(ctx);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(createRecord.mock.calls[0][1]).toHaveProperty("record.embed", {
    $type: "app.bsky.embed.recordWithMedia",
    record: { $type: "app.bsky.embed.record", record: quoted },
    media: {
      $type: "app.bsky.embed.external",
      external: { ...card, description: "" },
    },
  });
  expect(createRecord.mock.calls[1][1]).not.toHaveProperty("record.embed");
});
it.each([
  card,
  { ...card, title: " " },
  { ...card, uri: "https://user:pass@example.test" },
  { ...card, uri: "javascript:alert(1)" },
  { ...card, description: "x".repeat(1001) },
])("rejects conflicting media or invalid card before writing %#", async (value) => {
  const ctx = context("one");
  if (value === card) {
    ctx.content.content[0].media = [
      { mediaType: "IMAGE", url: "https://example.test/file" },
    ];
  }
  ctx.content.providerSettings = {
    type: "BLUESKY",
    socialProviderId: "bsky",
    settings: { card: value },
  };
  await expect(run(ctx)).rejects.toMatchObject({ code: "PUBLISH_REJECTED" });
  expect(createRecord).not.toHaveBeenCalled();
});

it("rejects a stale checkpoint for a different post on the same profile", async () => {
  const ctx = context("one", "two");
  ctx.providerState = {
    blueskyTarget: { ...targetFor(2), postId: "other" },
    blueskyReceipts: [ref(1)],
  };
  createRecord.mockResolvedValue({ data: ref(2) });
  await expect(run(ctx)).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
  expect(createRecord).not.toHaveBeenCalled();
});
it.each([
  "content",
  "connection",
])("refuses a mismatched Bluesky %s before publishing", async (mismatch) => {
  const ctx = context("one");
  if (mismatch === "connection") {
    ctx.socialProviderId = "other";
  }
  ctx.content.socialProviderId = "other";
  createRecord.mockResolvedValue({ data: ref(1) });
  await expect(run(ctx)).rejects.toBeDefined();
  expect(createRecord).not.toHaveBeenCalled();
});

it("resumes a reply when an accepted media-only root is no longer available", async () => {
  const ctx = context("", "reply");
  ctx.providerState = {
    blueskyTarget: targetFor(2),
    blueskyReceipts: [ref(1)],
  };
  createRecord.mockResolvedValue({ data: ref(2) });
  expect(await run(ctx)).toMatchObject({ platformPostId: ref(1).uri });
  expect(createRecord).toHaveBeenCalledOnce();
});
