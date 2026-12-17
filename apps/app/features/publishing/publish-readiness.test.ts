import type {
  FullPostType,
  SocialProviderType,
} from "@delulu/core/publishing/post";
import { SocialTypes } from "@delulu/core/publishing/post";
import { describe, expect, it } from "vitest";
import { getPublishIssues } from "@/features/publishing/publish-readiness";

const segment = (
  text: string,
  media: FullPostType["content"][number]["media"] = []
): FullPostType["content"][number] => ({
  id: "",
  order: 0,
  name: "DEFAULT",
  text,
  media,
  tags: [],
  socialId: "global",
});
const provider = (
  socialId: string,
  socialType: SocialProviderType["socialType"],
  name = socialId
): SocialProviderType => ({ socialId, socialType, name });
const post = (
  content: FullPostType["content"],
  alternativeContent: FullPostType["alternativeContent"] = []
) => ({ content, alternativeContent });

describe("getPublishIssues", () => {
  it("asks for a channel before anything else", () => {
    expect(getPublishIssues([], post([segment("Hello")]))).toEqual([
      { id: "channels", message: "Choose at least one channel" },
    ]);
  });

  it("names each account that is missing required media", () => {
    const issues = getPublishIssues(
      [
        provider("yt", SocialTypes.YOUTUBE, "Swaraj Human"),
        provider("ig", SocialTypes.INSTAGRAM, "Swaraj"),
        provider("x", SocialTypes.TWITTER, "swaraj"),
      ],
      post([segment("Launch day")])
    );
    expect(issues.map((issue) => issue.message)).toEqual([
      "Swaraj Human: Add a video",
      "Swaraj: Add a video or images",
    ]);
  });

  it("reports empty text-only posts and is clear once content exists", () => {
    const x = [provider("x", SocialTypes.TWITTER, "swaraj")];
    expect(getPublishIssues(x, post([segment("  ")]))).toMatchObject([
      { id: "x:empty", message: "swaraj: Write something or add media" },
    ]);
    expect(getPublishIssues(x, post([segment("Shipped")]))).toEqual([]);
  });

  it("checks Spotlight video, Unicode description and locale for the selected profile", () => {
    const selected = [provider("snap", SocialTypes.SNAPCHAT)];
    const video = { mediaType: "VIDEO", durationSeconds: 15 } as const;
    const check = (item: ReturnType<typeof segment>, locale = "fr_CA") =>
      getPublishIssues(selected, post([item]), {
        snap: {
          type: "SNAPCHAT",
          socialProviderId: "snap",
          settings: { locale },
        },
      });
    const valid = segment("🌱".repeat(160), [video]);
    expect(check(valid)).toEqual([]);
    expect(check(valid, "fr-ca")).toMatchObject([{ id: "snap:locale" }]);
    for (const item of [
      segment(""),
      segment("", [video, video]),
      segment("🌱".repeat(161), [video]),
      segment("", [{ ...video, durationSeconds: 301 }]),
    ]) {
      expect(check(item)).toMatchObject([{ id: "snap:spotlight" }]);
    }
  });

  it("checks Farcaster bytes and image embeds on the selected cast", () => {
    const cast = [provider("cast", SocialTypes.FARCASTER)];
    const check = (part: ReturnType<typeof segment>) =>
      getPublishIssues(cast, post([part]));
    const image = {
      mediaType: "IMAGE",
      url: "https://example.test/fern.jpg",
    } as const;
    expect(check(segment("🌱".repeat(80)))).toEqual([]);
    expect(check(segment("", [image, image]))).toEqual([]);
    for (const part of [
      segment("🌱".repeat(81)),
      segment("Hi", [image, image, image]),
      segment("Hi", [{ mediaType: "VIDEO" }]),
      segment("Hi", [{ ...image, url: "http://example.test/a.jpg" }]),
      segment("Hi", [
        { ...image, url: "https://example.test/a.jpg?X-Amz-Signature=test" },
      ]),
    ]) {
      expect(check(part)).toMatchObject([
        { message: expect.stringContaining("Farcaster") },
      ]);
    }
  });

  it("uses Bluesky graphemes and byte limits on every segment", () => {
    const sky = [provider("sky", SocialTypes.BLUESKY)];
    const check = (text: string) =>
      getPublishIssues(sky, post([segment("Root"), segment(text)]));
    expect(check("🌱".repeat(300))).toEqual([]);
    expect(check("🌱".repeat(301))).toMatchObject([
      { message: expect.stringContaining("300") },
    ]);
    expect(check("a" + "\u0301".repeat(1500))).toMatchObject([
      { message: expect.stringContaining("3000") },
    ]);
  });

  it("checks Business Profile event details and media without requiring an optional summary", () => {
    const bakery = provider("bakery", SocialTypes.GOOGLE_BUSINESS);
    const check = (
      eventEnd: string | undefined,
      media: FullPostType["content"][number]["media"] = []
    ) =>
      getPublishIssues([bakery], post([segment("", media)]), {
        bakery: {
          socialProviderId: "bakery",
          type: "GOOGLE_BUSINESS",
          settings: {
            topicType: "EVENT",
            eventTitle: "Bread",
            eventStart: "2027-05-01T10:00",
            eventEnd,
          },
        },
      });
    expect(check(undefined)).toMatchObject([
      { message: expect.stringContaining("start and end") },
    ]);
    expect(check("2027-05-01T16:00")).toEqual([]);
    expect(check("2027-05-01T16:00", [{ mediaType: "VIDEO" }])).toMatchObject([
      { message: expect.stringContaining("photos only") },
    ]);
  });

  it("checks Pin titles, media and board against the selected version", () => {
    const pin = provider("pin", SocialTypes.PINTEREST);
    const image = { mediaType: "IMAGE", bucketKey: "vase.jpg" } as const;
    const shared = segment("Vase", [image]);
    const check = (item: typeof shared, boardId = "222") =>
      getPublishIssues(
        [pin],
        post([shared], [{ socialProvider: pin, content: [item] }]),
        {
          pin: {
            socialProviderId: "pin",
            type: "PINTEREST",
            settings: { boardId },
          },
        }
      );
    expect(check({ ...shared, title: "a".repeat(101) })).toMatchObject([
      { message: expect.stringContaining("100") },
    ]);
    expect(check(segment("Vase", [image, image]))).toMatchObject([
      { message: expect.stringContaining("exactly one") },
    ]);
    expect(check(shared, "")).toMatchObject([
      { message: expect.stringContaining("board") },
    ]);
    expect(check({ ...shared, title: "a".repeat(100) })).toEqual([]);
  });

  it("checks customized content instead of the shared draft", () => {
    const issues = getPublishIssues(
      [provider("x", SocialTypes.TWITTER, "swaraj")],
      post(
        [segment("Short shared text")],
        [
          {
            socialProvider: provider("x", SocialTypes.TWITTER, "swaraj"),
            content: [segment("a".repeat(290))],
          },
        ]
      )
    );
    expect(issues).toMatchObject([
      { id: "x:length", message: "swaraj: 10 characters over the 280 limit" },
    ]);
  });

  it("checks all TikTok photos and the creator's selected title and disclosure", () => {
    const check = (count: number, title: string, paid = false) =>
      getPublishIssues(
        [provider("tt", SocialTypes.TIKTOK)],
        post([
          {
            ...segment(
              "Caption",
              Array.from({ length: count }, () => ({ mediaType: "IMAGE" }))
            ),
            title,
          },
        ]),
        {
          tt: {
            type: "TIKTOK",
            socialProviderId: "tt",
            settings: {
              privacy: "SELF_ONLY",
              allowComments: false,
              allowDuet: false,
              allowStitch: false,
              promotionContent: paid ? "PAID" : "NONE",
            },
          },
        }
      );
    expect(check(35, "x".repeat(90))).toEqual([]);
    expect(check(36, "")).toMatchObject([
      { message: expect.stringContaining("35") },
    ]);
    expect(check(1, "x".repeat(91))).toMatchObject([
      { message: expect.stringContaining("90") },
    ]);
    expect(check(1, "", true)).toMatchObject([
      { message: expect.stringContaining("Paid partnerships") },
    ]);
  });

  it("requires an audience for the selected TikTok account even with a valid video", () => {
    const video = post([
      segment("", [{ mediaType: "VIDEO", bucketKey: "video.mp4" }]),
    ]);
    const selected = [provider("tt", SocialTypes.TIKTOK)];
    expect(getPublishIssues(selected, video)).toMatchObject([
      { id: "tt:privacy" },
    ]);
    expect(
      getPublishIssues(selected, video, {
        tt: {
          socialProviderId: "tt",
          type: "TIKTOK",
          settings: {
            privacy: "SELF_ONLY",
            allowComments: false,
            allowStitch: false,
            allowDuet: false,
            promotionContent: "NONE",
          },
        },
      })
    ).toEqual([]);
  });

  it("flags threads on platforms that only accept a single post", () => {
    const thread = post([
      segment("Part one", [{ mediaType: "IMAGE", bucketKey: "photo.jpg" }]),
      { ...segment("Part two"), order: 1 },
    ]);
    expect(
      getPublishIssues(
        [provider("ig", SocialTypes.INSTAGRAM, "Swaraj")],
        thread
      )
    ).toMatchObject([
      {
        id: "ig:thread",
        message: "Swaraj: Threads aren't supported. Keep a single post",
      },
    ]);
    expect(
      getPublishIssues([provider("x", SocialTypes.TWITTER, "swaraj")], thread)
    ).toEqual([]);
  });
});

it("checks the selected Instagram Story separately from the default caption", () => {
  const ig = provider("ig", SocialTypes.INSTAGRAM);
  const settings = {
    ig: {
      type: "INSTAGRAM",
      socialProviderId: "ig",
      settings: {
        shareToStory: true,
        shareToFeed: false,
        trialReels: false,
        graduationStrategy: "MANUAL",
      },
    },
  } as const;
  const photo = { mediaType: "IMAGE" } as const;
  const content = [segment("Feed caption", [photo])];
  expect(getPublishIssues([ig], post(content), settings)).toMatchObject([
    { message: expect.stringContaining("caption") },
  ]);
  expect(
    getPublishIssues(
      [ig],
      post(content, [{ socialProvider: ig, content: [segment("", [photo])] }]),
      settings
    )
  ).toEqual([]);
});

it("blocks a LinkedIn mention after a caption edit shifts the name", () => {
  const check = (text: string) =>
    getPublishIssues(
      [provider("li", SocialTypes.LINKEDIN)],
      post([segment(text)]),
      {
        li: {
          type: SocialTypes.LINKEDIN,
          socialProviderId: "li",
          settings: {
            visibility: "PUBLIC",
            mentions: [{ start: 3, name: "Jane", urn: "urn:li:person:ABC" }],
          },
        },
      }
    );
  expect(check("Hi Jane")).toEqual([]);
  expect(check("Hey Jane")).toMatchObject([{ id: "li:mentions" }]);
});
it("requires media removal before a LinkedIn poll can publish", () => {
  const issues = getPublishIssues(
    [provider("li", SocialTypes.LINKEDIN)],
    post([segment("Read", [{ mediaType: "IMAGE", bucketKey: "cover.jpg" }])]),
    {
      li: {
        type: SocialTypes.LINKEDIN,
        socialProviderId: "li",
        settings: {
          visibility: "PUBLIC",
          poll: {
            question: "Day?",
            options: ["Mon", "Tue"],
            duration: "ONE_DAY",
          },
        },
      },
    }
  );
  expect(issues).toMatchObject([{ id: "li:poll" }]);
});
it("allows an optional LinkedIn card image but blocks video and extra images", () => {
  const check = (media: FullPostType["content"][number]["media"]) =>
    getPublishIssues(
      [provider("li", SocialTypes.LINKEDIN)],
      post([segment("Read", media)]),
      {
        li: {
          type: SocialTypes.LINKEDIN,
          socialProviderId: "li",
          settings: {
            visibility: "PUBLIC",
            card: { uri: "https://example.test/", title: "News" },
          },
        },
      }
    );
  const image = { mediaType: "IMAGE", bucketKey: "cover.jpg" } as const;
  expect(check([])).toEqual([]);
  expect(check([image])).toEqual([]);
  expect(check([image, image])).toMatchObject([{ id: "li:card" }]);
  expect(check([{ mediaType: "VIDEO", bucketKey: "intro.mp4" }])).toMatchObject(
    [{ id: "li:card" }]
  );
});

it("checks the whole Instagram carousel and caption before submission", () => {
  const check = (count: number, length: number) =>
    getPublishIssues(
      [provider("ig", SocialTypes.INSTAGRAM)],
      post([
        segment(
          "x".repeat(length),
          Array.from({ length: count }, (_, i) => ({
            mediaType: i % 2 ? "VIDEO" : "IMAGE",
          }))
        ),
      ])
    );
  expect(check(20, 2200)).toEqual([]);
  expect(check(21, 2200)).toMatchObject([
    { message: expect.stringContaining("at most 20") },
  ]);
  expect(check(1, 2201)).toMatchObject([
    { message: expect.stringContaining("2200") },
  ]);
});

it("never treats a Trial Reel as an ordinary image or carousel", () => {
  const ig = provider("ig", SocialTypes.INSTAGRAM);
  const check = (...types: ("IMAGE" | "VIDEO")[]) =>
    getPublishIssues(
      [ig],
      post([
        segment(
          "Caption",
          types.map((mediaType) => ({ mediaType }))
        ),
      ]),
      {
        ig: {
          type: "INSTAGRAM",
          socialProviderId: "ig",
          settings: {
            shareToStory: false,
            shareToFeed: true,
            trialReels: true,
            graduationStrategy: "MANUAL",
          },
        },
      }
    );
  expect(check("VIDEO")).toEqual([]);
  for (const issues of [check(), check("IMAGE"), check("VIDEO", "VIDEO")]) {
    expect(issues).toMatchObject([
      { message: expect.stringContaining("Trial Reel") },
    ]);
  }
});

it("checks the Facebook Page's own photo or Reel selection", () => {
  const page = provider("fb", SocialTypes.FACEBOOK);
  const photo = { mediaType: "IMAGE" } as const;
  const video = { mediaType: "VIDEO" } as const;
  const photos = Array.from({ length: 10 }, () => photo);
  const check = (...media: FullPostType["content"][number]["media"]) =>
    getPublishIssues(
      [page],
      post(
        [segment("Default")],
        [{ socialProvider: page, content: [segment("Page", media)] }]
      )
    );
  expect(check()).toEqual([]);
  expect(check(...photos)).toEqual([]);
  expect(check(video)).toEqual([]);
  expect(check(video, photo)).toMatchObject([
    { message: expect.stringContaining("mixing") },
  ]);
  expect(check(video, video)).toMatchObject([
    { message: expect.stringContaining("one video") },
  ]);
  expect(check(...photos, photo)).toMatchObject([
    { message: expect.stringContaining("10 images") },
  ]);
  expect(check({ mediaType: "DOCUMENT" })).toMatchObject([
    { message: expect.stringContaining("image or video") },
  ]);
});

it("checks the media limit per Threads post and identifies an incomplete reply", () => {
  const providerAccount = provider("th", SocialTypes.THREADS);
  const carousel = Array.from({ length: 20 }, (_, i) => ({
    mediaType: i % 2 ? ("IMAGE" as const) : ("VIDEO" as const),
  }));
  const check = (reply: ReturnType<typeof segment>) =>
    getPublishIssues([providerAccount], post([segment("", carousel), reply]));
  expect(check(segment("", carousel))).toEqual([]);
  for (const reply of [
    segment(""),
    segment("", [...carousel, carousel[0]!]),
    segment("file", [{ mediaType: "DOCUMENT" }]),
  ]) {
    expect(check(reply)).toMatchObject([
      { message: expect.stringContaining("Post 2") },
    ]);
  }
});

it("checks YouTube metadata on the selected version and rejects extra attachments", () => {
  const yt = provider("yt", SocialTypes.YOUTUBE);
  const video = { mediaType: "VIDEO" as const, bucketKey: "clip.mp4" };
  const valid = {
    ...segment("🚀".repeat(5000), [video]),
    title: "🚀".repeat(100),
  };
  const check = (item: typeof valid) =>
    getPublishIssues(
      [yt],
      post([segment("Shared")], [{ socialProvider: yt, content: [item] }])
    );
  expect(check(valid)).toEqual([]);
  for (const item of [
    { ...valid, title: valid.title + "x" },
    { ...valid, title: "<private>" },
    { ...valid, text: valid.text + "x" },
    { ...valid, tags: [" "] },
    { ...valid, media: [video, video] },
  ]) {
    expect(check(item)).toMatchObject([{ id: "yt:content" }]);
  }
});

it("checks X attachments per post and names an invalid follow-up", () => {
  const x = [provider("x", SocialTypes.TWITTER)];
  const animation = { mediaType: "IMAGE", bucketKey: "animation.GIF" } as const;
  const photo = { mediaType: "IMAGE", bucketKey: "photo.jpg" } as const;
  const first = segment("Opening", [animation]);
  expect(
    getPublishIssues(x, post([first, segment("Details", [photo])]))
  ).toEqual([]);
  expect(
    getPublishIssues(x, post([first, segment("Details", [photo, animation])]))
  ).toMatchObject([
    {
      message:
        "x: Post 2: An animated GIF must be the only attachment on an X post",
    },
  ]);
});

it("uses X Article requirements instead of a short post length limit", () => {
  const issues = (
    title: string,
    media: FullPostType["content"][number]["media"] = []
  ) =>
    getPublishIssues(
      [provider("x", SocialTypes.TWITTER)],
      post([segment("a".repeat(500), media)]),
      {
        x: {
          socialProviderId: "x",
          type: "TWITTER",
          settings: {
            format: "article",
            articleTitle: title,
            replyRestriction: "everyone",
          },
        },
      }
    );
  expect(issues("Title")).toEqual([]);
  expect(issues("")).toMatchObject([
    { message: "x: Add a title for your X Article" },
  ]);
  expect(issues("Title", [{ mediaType: "VIDEO" }])).toMatchObject([
    { message: "x: X Articles support one optional cover image" },
  ]);
});
