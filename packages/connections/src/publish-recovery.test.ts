import { expect, it } from "vitest";
import {
  canResumePublish,
  confirmedPublication,
  resumableSegmentCount,
} from "./publish-recovery";

const tiktokPublishId = "publish_existing";

it.each([
  "INITIATED",
  "PUBLISH_COMPLETE",
])("resumes the same TikTok operation after %s", (tiktokStatus) => {
  const state = { tiktokPublishId, tiktokStatus };
  expect(canResumePublish("TIKTOK", state, "expired-lease")).toBe(true);
  expect(canResumePublish("TIKTOK", state, "retryable-error")).toBe(true);
});

it.each([
  undefined,
  {},
  { tiktokPublishId },
  { tiktokStatus: "INITIATED", tiktokPublishId: " " },
  { tiktokStatus: "PUBLISH_COMPLETE", tiktokPublishId, tiktokPublicPostId: 42 },
  {
    tiktokStatus: "INITIATED",
    tiktokPublishId,
    tiktokPublicPostId: "unexpected",
  },
  { tiktokStatus: "SEND_TO_USER_INBOX", tiktokPublishId },
  { tiktokStatus: "UNRECOGNIZED", tiktokPublishId },
  { tiktokStatus: "FAILED", tiktokPublishId, tiktokFailReason: "auth_removed" },
])("keeps ambiguous or terminal TikTok state out of automatic recovery: %j", (state) => {
  expect(canResumePublish("TIKTOK", state, "expired-lease")).toBe(false);
  expect(canResumePublish("TIKTOK", state, "retryable-error")).toBe(false);
});

it("requires matching TikTok ownership before resuming a rejected operation", () => {
  const target = {
    postId: "post",
    connectionId: "conn",
    profileId: "creator",
    privacy: "SELF_ONLY",
  };
  const state = {
    tiktokTarget: target,
    tiktokPublishId,
    tiktokStatus: "FAILED",
    tiktokFailReason: "internal",
  };
  expect(canResumePublish("TIKTOK", state, "retryable-error", target)).toBe(
    true
  );
  expect(canResumePublish("TIKTOK", state, "expired-lease", target)).toBe(
    false
  );
  expect(canResumePublish("TIKTOK", state, "retryable-error")).toBe(false);
  expect(
    canResumePublish("TIKTOK", state, "retryable-error", {
      ...target,
      postId: "other",
    })
  ).toBe(false);
});
it("keeps TikTok public identity separate from pending and private delivery", () => {
  const state = { tiktokStatus: "PUBLISH_COMPLETE", tiktokPublishId };
  const settings = {
    platform: "TIKTOK",
    values: { privacy: "PUBLIC_TO_EVERYONE" },
  };
  const published = { ...state, tiktokPublicPostId: "7361234567890123456" };
  expect(confirmedPublication("TIKTOK", settings, state, 1)).toBeUndefined();
  expect(
    confirmedPublication("TIKTOK", settings, published, 2)
  ).toBeUndefined();
  expect(
    confirmedPublication(
      "TIKTOK",
      settings,
      { ...state, tiktokPublicPostId: "invalid" },
      1
    )
  ).toBeUndefined();
  for (const username of [null, "", "other/path"]) {
    expect(
      confirmedPublication("TIKTOK", settings, published, 1, {
        username,
        profileId: "creator",
      })
    ).toEqual({
      platformPostId: published.tiktokPublicPostId,
      platformPostUrl: "",
    });
  }
});

it("allows a fresh attempt only on a reported temporary rejection", () => {
  const state = {
    tiktokPublishId,
    tiktokStatus: "FAILED",
    tiktokFailReason: "internal",
  };
  expect(canResumePublish("TIKTOK", state, "expired-lease")).toBe(false);
  expect(canResumePublish("TIKTOK", state, "retryable-error")).toBe(true);
});

it("resumes YouTube uploads only for the corresponding publisher", () => {
  const state = {
    youtubeUploadUrl: "https://www.googleapis.com/upload/session",
  };
  expect(canResumePublish("YOUTUBE", state, "expired-lease")).toBe(true);
  expect(canResumePublish("YOUTUBE", state, "retryable-error")).toBe(true);
  expect(
    canResumePublish("YOUTUBE", { youtubeUploadUrl: "" }, "retryable-error")
  ).toBe(false);
  expect(canResumePublish("TWITTER", state, "expired-lease")).toBe(false);
});

it("only recovers bounded Page-specific Reel polls", () => {
  const state = {
    facebookReelId: "123",
    facebookPageId: "page",
    facebookPolls: 1,
  };
  expect(canResumePublish("FACEBOOK", state, "expired-lease")).toBe(true);
  for (const value of [
    { ...state, facebookPolls: 30 },
    { ...state, facebookPageId: "" },
    { ...state, facebookReelId: "../feed" },
  ]) {
    expect(canResumePublish("FACEBOOK", value, "expired-lease")).toBe(false);
  }
});

const blueskyTarget = {
  postId: "post",
  connectionId: "conn",
  profileId: "did:plc:alice",
  segmentCount: 2,
};
const blueskyRoot = {
  uri: "at://did:plc:alice/app.bsky.feed.post/key",
  cid: "cid",
};
const blueskyReply = { ...blueskyRoot, uri: blueskyRoot.uri + "2" };
const prefix = { blueskyTarget, blueskyReceipts: [blueskyRoot] };
const complete = {
  blueskyTarget,
  blueskyReceipts: [blueskyRoot, blueskyReply],
};
const settingsBluesky = { platform: "BLUESKY", values: {} };
it.each([
  "expired-lease",
  "retryable-error",
] as const)("requires a matching partial Bluesky sequence for %s", (reason) => {
  expect(canResumePublish("BLUESKY", prefix, reason, blueskyTarget)).toBe(true);
  expect(canResumePublish("BLUESKY", prefix, reason)).toBe(false);
  for (const state of [
    complete,
    { blueskyReceipts: [blueskyRoot] },
    { ...prefix, blueskyCreating: true },
    { ...prefix, foreign: true },
    { ...prefix, blueskyReceipts: [{}] },
    { ...prefix, blueskyReceipts: [] },
  ]) {
    expect(canResumePublish("BLUESKY", state, reason, blueskyTarget)).toBe(
      false
    );
  }
});
it.each([
  { postId: "other" },
  { connectionId: "other" },
  { profileId: "did:plc:bob" },
  { segmentCount: 3 },
])("rejects a different Bluesky target %j for lease recovery and confirmation", (patch) => {
  const target = { ...blueskyTarget, ...patch, username: "alice" };
  expect(canResumePublish("BLUESKY", prefix, "expired-lease", target)).toBe(
    false
  );
  expect(
    confirmedPublication(
      "BLUESKY",
      settingsBluesky,
      complete,
      target.segmentCount,
      target
    )
  ).toBeUndefined();
});
it("checks Bluesky worker results against the accepted root and target", () => {
  const target = { ...blueskyTarget, username: "alice" };
  const result = {
    postId: "post",
    platformId: "conn",
    platformPostId: blueskyRoot.uri,
    platformPostUrl: "",
    postedAt: new Date(),
  };
  const state = {
    ...complete,
    executionOutcome: { status: "PUBLISHED", result },
  };
  expect(
    confirmedPublication("BLUESKY", settingsBluesky, state, 2, target, result)
  ).toMatchObject({
    platformPostId: blueskyRoot.uri,
    platformPostUrl: "https://bsky.app/profile/did:plc:alice/post/key",
  });
  for (const patch of [
    { platformPostId: blueskyReply.uri },
    { postId: "other" },
    { platformId: "other" },
  ]) {
    expect(
      confirmedPublication("BLUESKY", settingsBluesky, state, 2, target, {
        ...result,
        ...patch,
      })
    ).toBeUndefined();
  }
  expect(
    confirmedPublication(
      "BLUESKY",
      settingsBluesky,
      { ...state, blueskyCreating: true },
      2,
      target,
      result
    )
  ).toBeUndefined();
});

it("recovers an existing YouTube receipt and rejects unusable sessions", () => {
  expect(
    canResumePublish("YOUTUBE", { youtubeVideoId: "existing" }, "expired-lease")
  ).toBe(true);
  expect(
    canResumePublish(
      "YOUTUBE",
      { youtubeUploadUrl: "https://upload.example/session" },
      "expired-lease"
    )
  ).toBe(false);
});

it("only resumes a Pinterest media check before the create boundary", () => {
  const pinterestTarget = {
    postId: "post",
    connectionId: "connection",
    profileId: "profile",
    boardId: "222",
    boardSectionId: null,
    videoKey: "video.mp4",
  };
  const owner = { ...pinterestTarget, segmentCount: 1 };
  const state = { pinterestMediaId: "123", pinterestTarget, pinterestPolls: 1 };
  for (const reason of ["retryable-error", "expired-lease"] as const) {
    expect(canResumePublish("PINTEREST", state, reason, owner)).toBe(true);
    expect(canResumePublish("PINTEREST", state, reason)).toBe(false);
    for (const mismatch of [
      { segmentCount: 2 },
      { postId: "other" },
      { connectionId: "other" },
      { profileId: "other" },
      { boardId: "333" },
      { boardSectionId: "333" },
      { videoKey: "other.mp4" },
    ]) {
      expect(
        canResumePublish("PINTEREST", state, reason, { ...owner, ...mismatch })
      ).toBe(false);
    }
    for (const invalid of [
      { pinterestCreating: true },
      { pinterestCreating: false },
      { pinterestPolls: 30 },
      { pinterestMediaId: "../" },
      {
        pinterestTarget: {
          ...pinterestTarget,
          videoKey: "https://example.test/asset",
        },
      },
      {
        pinterestTarget: undefined,
        pinterestConnectionId: "connection",
        pinterestBoardId: "222",
      },
    ]) {
      expect(
        canResumePublish("PINTEREST", { ...state, ...invalid }, reason, owner)
      ).toBe(false);
    }
  }
});

const threadSettings = { platform: "THREADS", values: {} };
const articleSettings = { platform: "TWITTER", values: { format: "article" } };

it.each(
  [
    undefined,
    null,
    [],
    ["123"],
    ["123", "456", "789"],
    ["123", "123"],
    ["123", null],
    ["123", 456],
    ["123", " 456"],
    ["123", "0"],
    ["123", "456/789"],
  ].map((ids) => ({ ids }))
)("rejects incomplete or invalid segment evidence $ids", ({ ids }) => {
  expect(
    confirmedPublication(
      "THREADS",
      threadSettings,
      { publishedSegmentIds: ids },
      2
    )
  ).toBeUndefined();
});

it("requires receipt evidence matching the exact destination and format", () => {
  const state = { publishedSegmentIds: ["111", "222"] };
  expect(confirmedPublication("THREADS", threadSettings, state, 2)).toEqual({
    platformPostId: "111",
    platformPostUrl: "",
  });
  expect(
    confirmedPublication("TWITTER", threadSettings, state, 2)
  ).toBeUndefined();
  expect(
    confirmedPublication(
      "LINKEDIN",
      { platform: "LINKEDIN", values: {} },
      state,
      2
    )
  ).toBeUndefined();
  expect(
    confirmedPublication("TWITTER", articleSettings, state, 2)
  ).toBeUndefined();
  expect(
    confirmedPublication("TWITTER", articleSettings, { articleId: "300" }, 1)
  ).toBeUndefined();
  const published = { articleId: "300", articlePostId: "301" };
  expect(
    confirmedPublication("TWITTER", articleSettings, published, 1)
  ).toEqual({ platformPostId: "301", platformPostUrl: "" });
  expect(
    confirmedPublication("TWITTER", articleSettings, published, 2)
  ).toBeUndefined();
  expect(
    confirmedPublication(
      "TWITTER",
      articleSettings,
      { ...published, ...state },
      1
    )
  ).toBeUndefined();
});

const target = {
  postId: "post_a",
  connectionId: "connection_a",
  profileId: "profile_a",
  username: "user",
};
const pin = {
  stage: "pinterest_published",
  postId: target.postId,
  connectionId: target.connectionId,
  boardId: "222",
  boardSectionId: "333",
  pinId: "444",
};
const selectedPin = {
  platform: "PINTEREST",
  values: { boardId: "222", boardSectionId: "333" },
};
it("binds a complete Pin receipt to its exact board, section, post and connection", () => {
  const recover = (state: Record<string, unknown>) =>
    confirmedPublication("PINTEREST", selectedPin, state, 1, target);
  expect(recover(pin)).toEqual({
    platformPostId: "444",
    platformPostUrl: "https://www.pinterest.com/pin/444/",
  });
  for (const change of [
    { pinId: "../" },
    { pinId: "0" },
    { postId: "other" },
    { connectionId: "other" },
    { boardSectionId: null },
    { boardSectionId: "334" },
    { boardId: "221" },
    { pinterestCreating: true },
    { stage: "processing" },
  ]) {
    expect(recover({ ...pin, ...change })).toBeUndefined();
  }
  expect(
    confirmedPublication("PINTEREST", selectedPin, pin, 2, target)
  ).toBeUndefined();
  expect(
    confirmedPublication(
      "PINTEREST",
      { platform: "PINTEREST", values: { boardId: "222" } },
      { ...pin, boardSectionId: null },
      1,
      target
    )?.platformPostId
  ).toBe("444");
  const mixed = {
    ...pin,
    pinterestBoardId: "222",
    pinterestConnectionId: "connection_a",
    pinterestPolls: 1,
    pinterestMediaId: "123",
  };
  expect(canResumePublish("PINTEREST", mixed, "expired-lease")).toBe(false);
  expect(recover(mixed)).toBeUndefined();
});

it("reconciles Pin execution only with a matching profile and receipt", () => {
  const bound = { ...pin, profileId: target.profileId };
  const execution = {
    postId: target.postId,
    platformId: target.connectionId,
    platformPostId: "444",
    platformPostUrl: "https://www.pinterest.com/pin/444/",
    postedAt: new Date(),
  };
  const recover = (receipt: typeof bound, result = execution) =>
    confirmedPublication(
      "PINTEREST",
      selectedPin,
      { ...receipt, executionOutcome: { status: "PUBLISHED", result } },
      1,
      target,
      result
    );
  expect(recover(bound)?.platformPostId).toBe("444");
  expect(recover({ ...bound, profileId: "other" })).toBeUndefined();
  expect(recover({ ...bound, boardSectionId: "998" })).toBeUndefined();
  expect(
    recover(bound, { ...execution, platformPostId: "999" })
  ).toBeUndefined();
  expect(recover(bound, { ...execution, postId: "other" })).toBeUndefined();
});

it("requires a matching create marker when the worker alone saved the Pin result", () => {
  const result = {
    postId: target.postId,
    platformId: target.connectionId,
    platformPostId: "444",
    platformPostUrl: "https://www.pinterest.com/pin/444/",
    postedAt: new Date(),
  };
  const owner = {
    postId: target.postId,
    connectionId: target.connectionId,
    profileId: target.profileId,
    boardId: "222",
    boardSectionId: "333",
    videoKey: "video.mp4",
  };
  const state = {
    pinterestTarget: owner,
    pinterestMediaId: "123",
    pinterestPolls: 2,
    pinterestCreating: true,
    executionOutcome: { status: "PUBLISHED", result },
  };
  const recover = (changes: Record<string, unknown>) =>
    confirmedPublication(
      "PINTEREST",
      selectedPin,
      { ...state, ...changes },
      1,
      target,
      result
    );
  expect(recover({})?.platformPostId).toBe("444");
  expect(recover({ pinterestCreating: false })).toBeUndefined();
  expect(
    recover({ pinterestTarget: { ...owner, profileId: "another" } })
  ).toBeUndefined();
  expect(
    recover({ pinterestTarget: { ...owner, boardSectionId: null } })
  ).toBeUndefined();
});

it("uses the Instagram ID when permalink recovery has ended for the same profile", () => {
  const settings = { platform: "INSTAGRAM", values: {} };
  const state = {
    stage: "instagram_published",
    mediaId: "ig_123",
    postId: target.postId,
    connectionId: target.connectionId,
    profileId: target.profileId,
  };
  const recover = (change: Record<string, unknown>) =>
    confirmedPublication("INSTAGRAM", settings, { ...state, ...change }, 1, {
      ...target,
      terminal: true,
    });
  expect(recover({})).toEqual({
    platformPostId: "ig_123",
    platformPostUrl: "",
  });
  expect(
    confirmedPublication("INSTAGRAM", settings, state, 1, target)
  ).toBeUndefined();
  for (const change of [
    { profileId: "other" },
    { connectionId: "other" },
    { postId: "other" },
    { stage: "instagram_publishing" },
    { mediaId: "" },
    { mediaId: "../path" },
  ]) {
    expect(recover(change)).toBeUndefined();
  }
});

it("refuses to attribute a confirmed post to another destination or revision target", () => {
  const card = {
    uri: "https://example.test",
    title: "Release",
    description: "Details",
  };
  const poll = {
    question: "Which day?",
    options: ["Monday", "Tuesday"],
    duration: "THREE_DAYS",
  };
  const mention = { start: 0, name: "Jane", urn: "urn:li:person:ABC" };
  const reshareOf = "urn:li:ugcPost:567";
  const cases = [
    {
      platform: "LINKEDIN",
      values: { visibility: "PUBLIC", mentions: [mention] },
      receipt: {
        organization: false,
        visibility: "PUBLIC",
        mentions: [mention],
        remoteId: "urn:li:share:42",
      },
      changes: [
        { mentions: undefined },
        { mentions: [{ ...mention, urn: "urn:li:person:DEF" }] },
        { mentions: [{ ...mention, start: 1 }] },
        { mentions: [{ ...mention, name: "John" }] },
      ],
    },
    {
      platform: "LINKEDIN",
      values: { visibility: "PUBLIC", reshareOf },
      receipt: {
        organization: false,
        visibility: "PUBLIC",
        reshareOf,
        remoteId: "urn:li:share:42",
      },
      changes: [
        { reshareOf: undefined },
        { reshareOf: "urn:li:share:567" },
        { remoteId: reshareOf },
        { card },
        { poll },
      ],
    },
    {
      platform: "LINKEDIN",
      values: { visibility: "PUBLIC", poll },
      receipt: {
        organization: false,
        visibility: "PUBLIC",
        poll,
        remoteId: "urn:li:share:42",
      },
      changes: [
        { poll: undefined },
        { poll: { ...poll, question: "Why?" } },
        { poll: { ...poll, options: ["Tuesday", "Monday"] } },
        { poll: { ...poll, duration: "ONE_DAY" } },
      ],
    },
    {
      platform: "LINKEDIN",
      values: { visibility: "PUBLIC", card },
      receipt: {
        organization: false,
        visibility: "PUBLIC",
        card,
        remoteId: "urn:li:share:42",
      },
      changes: [
        { card: undefined },
        { card: { ...card, title: "other" } },
        { card: { ...card, description: "other" } },
        { card: { ...card, uri: "https://other.test" } },
      ],
    },
    {
      platform: "LINKEDIN",
      values: { visibility: "CONNECTIONS" },
      receipt: {
        organization: false,
        visibility: "CONNECTIONS",
        remoteId: "urn:li:share:6844785523593134080",
      },
      changes: [
        { organization: true },
        { disableResharing: true },
        { card: { uri: "https://example.test", title: "Different" } },
        { visibility: "PUBLIC" },
        { visibility: "LOGGED_IN" },
        { remoteId: "urn:li:person:123" },
      ],
    },
    {
      platform: "FARCASTER",
      values: { channelId: "dev" },
      receipt: { channelId: "dev", remoteId: "0x" + "b".repeat(40) },
      changes: [
        { channelId: null },
        { channelId: "other" },
        { remoteId: "0x123" },
      ],
    },
    {
      platform: "GOOGLE_BUSINESS",
      values: { topicType: "OFFER" },
      receipt: {
        topicType: "OFFER",
        remoteId: "accounts/1/locations/2/localPosts/3",
        searchUrl: "https://local.google.com/place?lpsid=3",
      },
      changes: [
        { topicType: "EVENT" },
        { remoteId: "accounts/9/locations/2/localPosts/3" },
        { remoteId: "accounts/1/locations/9/localPosts/3" },
        { googleBusinessPolls: 1 },
      ],
    },
  ] as const;
  for (const { platform, values, receipt, changes } of cases) {
    const binding = {
      postId: "post",
      connectionId: "connection",
      profileId: platform === "GOOGLE_BUSINESS" ? "locations/2" : "42",
    };
    const selected = {
      ...binding,
      googleBusinessAccount: "accounts/1",
      username: "profile",
    };
    const settings = { platform, values };
    const state = { ...binding, ...receipt, platform };
    const recover = (patch: Record<string, unknown>) =>
      confirmedPublication(
        platform,
        settings,
        { ...state, ...patch },
        1,
        selected
      );
    const execution = {
      postId: binding.postId,
      platformId:
        platform === "GOOGLE_BUSINESS"
          ? binding.profileId
          : binding.connectionId,
      platformPostId: receipt.remoteId,
      platformPostUrl: "https://example.test/unverified",
      postedAt: new Date(),
    };
    const recoverWithResult = (
      patch: Record<string, unknown>,
      result = execution
    ) =>
      confirmedPublication(
        platform,
        settings,
        {
          ...state,
          ...patch,
          executionOutcome: { status: "PUBLISHED", result },
        },
        1,
        selected,
        result
      );
    expect(recover({})?.platformPostId).toBe(receipt.remoteId);
    expect(recoverWithResult({})).toEqual(recover({}));
    if (platform === "FARCASTER") {
      const recoverCast = (platformPostId: string) => {
        const result = { ...execution, platformPostId };
        return confirmedPublication(
          platform,
          settings,
          { executionOutcome: { status: "PUBLISHED", result } },
          1,
          selected,
          result
        );
      };
      expect(recoverCast(receipt.remoteId)).toEqual(recover({}));
      expect(recoverCast("0x123")).toBeUndefined();
    }
    for (const change of [
      { postId: "other" },
      { platformId: "other" },
      { platformPostId: "other" },
    ]) {
      expect(
        recoverWithResult({}, { ...execution, ...change })
      ).toBeUndefined();
    }
    expect(
      confirmedPublication(platform, settings, state, 2, selected)
    ).toBeUndefined();
    expect(canResumePublish(platform, state, "expired-lease")).toBe(false);
    for (const change of [
      ...changes,
      { connectionId: "another" },
      { profileId: "another" },
      { postId: "another" },
      { platform: "OTHER" },
      { remoteId: "" },
    ]) {
      expect(recover(change)).toBeUndefined();
      expect(recoverWithResult(change)).toBeUndefined();
    }
    if (platform === "GOOGLE_BUSINESS") {
      expect(
        recover({ searchUrl: "https://local.google.com@other.test/hijack" })
          ?.platformPostUrl
      ).toBe("https://business.google.com/");
      expect(
        canResumePublish(
          platform,
          {
            ...state,
            googleBusinessPost: receipt.remoteId,
            googleBusinessPolls: 1,
          },
          "expired-lease"
        )
      ).toBe(false);
    }
    if (platform === "LINKEDIN") {
      expect(
        confirmedPublication(platform, settings, state, 1, {
          ...selected,
          linkedinTargetType: "organization",
        })
      ).toBeUndefined();
    }
  }
});

it.each([
  "feed",
  "story",
  "reel",
])("binds a final Facebook %s receipt to a public Page target", (kind) => {
  const target = {
    postId: "post",
    connectionId: "connection",
    profileId: "42",
    username: "user",
  };
  const values = { privacy: "PUBLIC", shareToStory: kind === "story" };
  const remoteId = kind === "reel" ? "123" : "42_123";
  const state = {
    platform: "FACEBOOK",
    postId: "post",
    connectionId: "connection",
    profileId: "42",
    kind,
    remoteId,
  };
  const read = (change: Record<string, unknown>, settings: object = values) =>
    confirmedPublication(
      "FACEBOOK",
      { platform: "FACEBOOK", values: settings },
      { ...state, ...change },
      1,
      target
    );
  expect(read({})?.platformPostId).toBe(remoteId);
  for (const change of [
    { postId: "other" },
    { connectionId: "other" },
    { profileId: "99" },
    { remoteId: "99_123" },
    { remoteId: "invalid" },
    { kind: "draft" },
    { facebookPolls: 1 },
  ]) {
    expect(read(change)).toBeUndefined();
  }
  expect(read({}, { ...values, privacy: "ONLY_ME" })).toBeUndefined();
  expect(
    read({}, { ...values, shareToStory: !values.shareToStory })
  ).toBeUndefined();
  if (kind === "reel") {
    expect(read({ remoteId: "42_123" })).toBeUndefined();
  }
  for (const partial of [
    { facebookReelId: "123" },
    { facebookStoryMediaId: "123", facebookStoryType: "photo" },
  ]) {
    const mixed = {
      ...state,
      ...partial,
      facebookPageId: "42",
      facebookPolls: 1,
    };
    expect(canResumePublish("FACEBOOK", mixed, "expired-lease")).toBe(false);
    expect(read(mixed)).toBeUndefined();
  }
});

it.each([
  "TWITTER",
  "THREADS",
] as const)("resumes %s only between confirmed writes for the same target", (platform) => {
  const target = {
    postId: "post",
    connectionId: "conn",
    profileId: "creator",
    segmentCount: 2,
  };
  const threadTarget = { ...target, platform };
  const state = { threadTarget, publishedSegmentIds: ["101"] };
  const complete = { ...state, publishedSegmentIds: ["101", "102"] };
  const settings = { platform, values: {} };
  for (const reason of ["expired-lease", "retryable-error"] as const) {
    expect(canResumePublish(platform, state, reason, target)).toBe(true);
    for (const invalid of [
      { ...state, creatingSegment: true },
      { ...state, threadTarget: { ...threadTarget, platform: "other" } },
      { publishedSegmentIds: ["101"] },
      { ...state, articleId: "555" },
      complete,
    ]) {
      expect(canResumePublish(platform, invalid, reason, target)).toBe(false);
    }
  }
  expect(
    confirmedPublication(platform, settings, complete, 2, {
      ...target,
      username: "creator",
    })
  ).toMatchObject({ platformPostId: "101" });
  for (const patch of [
    { profileId: "other" },
    { postId: "other" },
    { connectionId: "other" },
    { segmentCount: 3 },
  ]) {
    const other = { ...target, ...patch, username: "creator" };
    expect(canResumePublish(platform, state, "expired-lease", other)).toBe(
      false
    );
    expect(
      confirmedPublication(
        platform,
        settings,
        complete,
        other.segmentCount,
        other
      )
    ).toBeUndefined();
  }
  expect(
    confirmedPublication(
      platform,
      settings,
      { ...complete, creatingSegment: true },
      2,
      { ...target, username: "creator" }
    )
  ).toBeUndefined();
});

it("reclaims an X Article only before publication on the same target", () => {
  const { username, ...articleTarget } = target;
  const draft = { articleId: "300", articleTarget };
  const input = { ...target, format: "article", segmentCount: 1 };
  const resume = (state: Record<string, unknown>, owner = input) =>
    canResumePublish("TWITTER", state, "expired-lease", owner);
  expect(resume(draft)).toBe(true);
  expect(resume({ articleId: "300" })).toBe(false);
  expect(resume({ ...draft, publishingArticle: true })).toBe(false);
  expect(resume(draft, { ...input, format: "post" })).toBe(false);
  const result = { ...draft, articlePostId: "301" };
  expect(resume(result)).toBe(false);
  expect(
    confirmedPublication("TWITTER", articleSettings, result, 1, target)
      ?.platformPostId
  ).toBe("301");
  for (const key of ["profileId", "postId", "connectionId"]) {
    const other = { ...input, [key]: "changed" };
    expect(resume(draft, other)).toBe(false);
    expect(
      confirmedPublication("TWITTER", articleSettings, result, 1, other)
    ).toBeUndefined();
  }
  const execution = {
    platformPostId: "302",
    platformPostUrl: "",
    platformId: target.connectionId,
    postId: target.postId,
    postedAt: new Date(),
  };
  expect(
    confirmedPublication(
      "TWITTER",
      articleSettings,
      result,
      1,
      target,
      execution
    )
  ).toBeUndefined();
});

it("only reclaims a Google Business poll for the original post, topic, account and location", () => {
  const owner = {
    postId: "post",
    connectionId: "connection",
    topicType: "OFFER",
  };
  const target = {
    ...owner,
    profileId: "locations/2",
    googleBusinessAccount: "accounts/1",
    segmentCount: 1,
  };
  const state = {
    googleBusinessTarget: owner,
    googleBusinessPost: "accounts/1/locations/2/localPosts/3",
    googleBusinessPolls: 0,
  };
  expect(
    canResumePublish("GOOGLE_BUSINESS", state, "expired-lease", target)
  ).toBe(true);
  for (const patch of [
    { postId: "other" },
    { connectionId: "other" },
    { profileId: "locations/3" },
    { topicType: "EVENT" },
    { segmentCount: 2 },
    { googleBusinessAccount: "accounts/9" },
  ]) {
    expect(
      canResumePublish("GOOGLE_BUSINESS", state, "expired-lease", {
        ...target,
        ...patch,
      })
    ).toBe(false);
  }
});
it("rejects a worker result conflicting with the confirmed Google Business location receipt", () => {
  const target = {
    postId: "post",
    connectionId: "conn",
    profileId: "locations/2",
    googleBusinessAccount: "accounts/1",
    username: "",
  };
  const settings = {
    platform: "GOOGLE_BUSINESS",
    values: { topicType: "EVENT" },
  };
  const remoteId = "accounts/1/locations/2/localPosts/3";
  const result = {
    postId: "post",
    platformId: "locations/2",
    platformPostId: remoteId,
    platformPostUrl: "",
    postedAt: new Date(),
  };
  const state = {
    postId: "post",
    connectionId: "conn",
    profileId: "locations/2",
    platform: "GOOGLE_BUSINESS",
    topicType: "EVENT",
    remoteId,
    searchUrl: "",
    executionOutcome: { status: "PUBLISHED", result },
  };
  expect(
    confirmedPublication("GOOGLE_BUSINESS", settings, state, 1, target, result)
      ?.platformPostId
  ).toBe(remoteId);
  for (const patch of [
    { platformPostId: remoteId + "9" },
    { postId: "other" },
    { platformId: "locations/3" },
  ]) {
    expect(
      confirmedPublication("GOOGLE_BUSINESS", settings, state, 1, target, {
        ...result,
        ...patch,
      })
    ).toBeUndefined();
  }
  expect(
    confirmedPublication(
      "GOOGLE_BUSINESS",
      settings,
      { ...state, connectionId: "other" },
      1,
      target,
      result
    )
  ).toBeUndefined();
});

it("recovers a fenced Google Business result if the final receipt write failed after polling", () => {
  const target = {
    postId: "post",
    connectionId: "conn",
    profileId: "locations/2",
    googleBusinessAccount: "accounts/1",
    username: "",
  };
  const settings = {
    platform: "GOOGLE_BUSINESS",
    values: { topicType: "EVENT" },
  };
  const remoteId = "accounts/1/locations/2/localPosts/3";
  const result = {
    postId: "post",
    platformId: "locations/2",
    platformPostId: remoteId,
    platformPostUrl: "https://local.google.com/place",
    postedAt: new Date(),
  };
  const state = {
    googleBusinessTarget: {
      postId: "post",
      connectionId: "conn",
      topicType: "EVENT",
    },
    googleBusinessPost: remoteId,
    googleBusinessPolls: 1,
    executionOutcome: { status: "PUBLISHED", result },
  };
  const recover = (progress: Record<string, unknown>) =>
    confirmedPublication(
      "GOOGLE_BUSINESS",
      settings,
      progress,
      1,
      target,
      result
    );
  expect(recover(state)).toMatchObject({
    platformPostId: remoteId,
    platformPostUrl: result.platformPostUrl,
  });
  expect(
    recover({ ...state, googleBusinessPost: remoteId + "4" })
  ).toBeUndefined();
  expect(
    recover({
      ...state,
      googleBusinessTarget: {
        ...state.googleBusinessTarget,
        topicType: "OFFER",
      },
    })
  ).toBeUndefined();
  expect(recover({ ...state, unexpected: true })).toBeUndefined();
});

it.each([
  "instagram",
  "feed",
  "story",
  "reel",
])("requires matching Meta execution and provider evidence for %s", (kind) => {
  const owner = { postId: "post", connectionId: "connection", profileId: "42" };
  const platform = kind === "instagram" ? "INSTAGRAM" : "FACEBOOK";
  const settings = {
    platform,
    values:
      platform === "INSTAGRAM"
        ? {}
        : { privacy: "PUBLIC", shareToStory: kind === "story" },
  };
  const remoteId =
    kind === "reel" ? "123" : kind === "instagram" ? "ig_123" : "42_123";
  const receipt =
    kind === "instagram"
      ? { ...owner, stage: "instagram_published", mediaId: remoteId }
      : { ...owner, platform, kind, remoteId };
  const pending =
    kind === "instagram"
      ? { ...owner, stage: "instagram_publishing", containerId: "container" }
      : kind === "feed"
        ? { ...owner, stage: "facebook_feed_publishing" }
        : kind === "story"
          ? {
              facebookStoryMediaId: "888",
              facebookStoryType: "photo",
              facebookPageId: "42",
              facebookPolls: 0,
            }
          : {
              facebookReelId: remoteId,
              facebookPageId: "42",
              facebookPolls: 0,
            };
  const result = {
    postId: "post",
    platformId: "connection",
    platformPostId: remoteId,
    platformPostUrl: "",
    postedAt: new Date(),
  };
  const read = (
    state: object,
    change: Partial<typeof result> = {},
    profileId = "42"
  ) => {
    const execution = { ...result, ...change };
    return confirmedPublication(
      platform,
      settings,
      {
        ...state,
        executionOutcome: { status: "PUBLISHED", result: execution },
      },
      1,
      { ...owner, username: "user", profileId },
      execution
    );
  };
  for (const state of [receipt, pending]) {
    expect(read(state)?.platformPostId).toBe(remoteId);
    expect(read(state, { postId: "another" })).toBeUndefined();
    expect(read(state, { platformId: "another" })).toBeUndefined();
    expect(read(state, { platformPostId: "../invalid" })).toBeUndefined();
    expect(read(state, {}, "other")).toBeUndefined();
    expect(read({ ...state, unexpected: true })).toBeUndefined();
  }
  if (kind === "instagram") {
    expect(read({})?.platformPostId).toBe(remoteId);
    expect(read({}, { platformId: "INSTAGRAM" })).toBeUndefined();
    expect(read({}, { platformPostId: "../invalid" })).toBeUndefined();
  }
  if (kind === "feed") {
    expect(read({})?.platformPostId).toBe(remoteId);
    expect(read({}, { platformPostId: "123" })).toBeUndefined();
    expect(read({}, {}, "other")).toBeUndefined();
  }
  expect(read({ unknownMarker: true })).toBeUndefined();
  expect(read({}, { postId: "another" })).toBeUndefined();
  expect(read(receipt, { platformPostId: "456" })).toBeUndefined();
  if (kind === "reel") {
    expect(read(pending, { platformPostId: "456" })).toBeUndefined();
  }
});

it("requires the YouTube worker result to match the video, channel and job before recovery", () => {
  const owner = {
    postId: "post",
    profileId: "channel",
    connectionId: "connection",
    username: "creator",
  };
  const youtubeBinding = {
    channelId: owner.profileId,
    connectionId: owner.connectionId,
    postId: owner.postId,
  };
  const receipt = {
    youtubeVideoId: "original",
    youtubeBinding,
    youtubeThumbnailComplete: true,
  };
  const result = {
    postId: "post",
    platformId: "connection",
    platformPostId: "original",
    platformPostUrl: "https://example.test/other",
    postedAt: new Date(),
  };
  const recover = (state: object, change: Partial<typeof result> = {}) => {
    const execution = { ...result, ...change };
    const saved = {
      ...state,
      executionOutcome: { status: "PUBLISHED", result: execution },
    };
    return confirmedPublication(
      "YOUTUBE",
      { platform: "YOUTUBE", values: {} },
      saved,
      1,
      owner,
      execution
    );
  };
  for (const change of [
    { postId: "other" },
    { platformId: "other" },
    { platformPostId: "replacement" },
  ]) {
    expect(recover(receipt, change)).toBeUndefined();
  }
  for (const state of [
    { ...receipt, youtubeBinding: { ...youtubeBinding, channelId: "other" } },
    { ...receipt, unknown: true },
    {
      youtubeBinding,
      youtubeUploadUrl: "https://www.googleapis.com/upload/session",
    },
    { ...receipt, youtubeThumbnailComplete: "true" },
  ]) {
    expect(recover(state)).toBeUndefined();
  }
  expect(
    canResumePublish(
      "YOUTUBE",
      { ...receipt, executionOutcome: { status: "PUBLISHED", result } },
      "expired-lease"
    )
  ).toBe(false);
  expect(
    canResumePublish(
      "YOUTUBE",
      {
        youtubeUploadUrl: "https://www.googleapis.com/upload/session",
        executionOutcome: { status: "PUBLISHED", result },
      },
      "expired-lease"
    )
  ).toBe(false);
  expect(recover(receipt)).toEqual({
    platformPostId: "original",
    platformPostUrl: "https://www.youtube.com/watch?v=original",
  });
});

it.each([
  "TWITTER",
  "THREADS",
])("requires all legacy %s receipts even with a saved worker success", (platform) => {
  const result = {
    platformId: target.connectionId,
    postId: target.postId,
    postedAt: new Date(),
    platformPostId: "101",
    platformPostUrl: "",
  };
  const recover = (progress: Record<string, unknown>, article = false) =>
    confirmedPublication(
      platform,
      article ? articleSettings : { platform, values: {} },
      { ...progress, executionOutcome: { status: "PUBLISHED", result } },
      article ? 1 : 2,
      target,
      result
    );
  expect(recover({ publishedSegmentIds: ["101", "102"] })?.platformPostId).toBe(
    "101"
  );
  for (const ids of [["101"], ["101", "101"], ["102", "101"]]) {
    expect(recover({ publishedSegmentIds: ids })).toBeUndefined();
  }
  if (platform === "TWITTER") {
    expect(recover({ articleId: "333" }, true)).toBeUndefined();
    expect(
      recover({ articleId: "333", articlePostId: "222" }, true)
    ).toBeUndefined();
    expect(
      recover({ articleId: "333", articlePostId: "101" }, true)?.platformPostId
    ).toBe("101");
  }
});

it("recovers a saved LinkedIn video success only after a matching create intent", () => {
  const platform = "LINKEDIN";
  const values = { visibility: "PUBLIC", disableResharing: true };
  const result = {
    platformId: target.connectionId,
    postId: target.postId,
    postedAt: new Date(),
    platformPostId: "urn:li:share:101",
    platformPostUrl: "https://www.linkedin.com/feed/update/urn:li:share:101",
  };
  const intent = {
    stage: "linkedin_creating",
    postId: target.postId,
    profileId: target.profileId,
    connectionId: target.connectionId,
    ...values,
    organization: false,
    videoKey: "video",
    coverKey: null,
    video: "urn:li:video:123",
  };
  const recover = (progress: Record<string, unknown>, saved = result) =>
    confirmedPublication(
      platform,
      { platform, values },
      { ...progress, executionOutcome: { status: "PUBLISHED", result: saved } },
      1,
      target,
      saved
    );
  expect(recover(intent)?.platformPostId).toBe(result.platformPostId);
  expect(recover({})?.platformPostId).toBe(result.platformPostId);
  expect(recover({}, { ...result, platformId: "other" })).toBeUndefined();
  expect(recover({}, { ...result, platformPostId: "invalid" })).toBeUndefined();
  for (const patch of [
    { stage: "linkedin_processing" },
    { profileId: "other" },
    { organization: true },
    { disableResharing: false },
    { visibility: "CONNECTIONS" },
    { video: "broken" },
  ]) {
    expect(recover({ ...intent, ...patch })).toBeUndefined();
  }
});

it("skips media only for the accepted TikTok segment and matching audience", () => {
  const tiktokTarget = {
    postId: "post",
    connectionId: "connection",
    profileId: "creator",
    privacy: "SELF_ONLY",
  };
  const target = { ...tiktokTarget, segmentCount: 1 };
  const state = { tiktokTarget, tiktokPublishId, tiktokStatus: "INITIATED" };
  expect(resumableSegmentCount("TIKTOK", state, target)).toBe(1);
  expect(
    resumableSegmentCount(
      "TIKTOK",
      { ...state, tiktokStatus: "PUBLISH_COMPLETE" },
      target
    )
  ).toBe(1);
  for (const patch of [
    { profileId: "other" },
    { privacy: "PUBLIC_TO_EVERYONE" },
    { connectionId: "other" },
    { postId: "other" },
    { segmentCount: 2 },
  ]) {
    expect(
      resumableSegmentCount("TIKTOK", state, { ...target, ...patch })
    ).toBe(0);
  }
  for (const invalid of [
    { tiktokPublishId, tiktokStatus: "INITIATED" },
    { ...state, tiktokStatus: "FAILED" },
    { ...state, tiktokStatus: "SEND_TO_USER_INBOX" },
  ]) {
    expect(resumableSegmentCount("TIKTOK", invalid, target)).toBe(0);
  }
});
