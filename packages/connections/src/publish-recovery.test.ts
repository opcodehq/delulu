import { expect, it } from "vitest";
import { canResumePublish, confirmedPublication } from "./publish-recovery";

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

it("only resumes confirmed Bluesky records between creates", () => {
  const state = {
    blueskyReceipts: [
      { uri: "at://did:plc:alice/app.bsky.feed.post/key", cid: "cid" },
    ],
  };
  for (const reason of ["retryable-error", "expired-lease"] as const) {
    expect(canResumePublish("BLUESKY", state, reason)).toBe(true);
    expect(
      canResumePublish("BLUESKY", { ...state, blueskyCreating: true }, reason)
    ).toBe(false);
    expect(canResumePublish("BLUESKY", { blueskyReceipts: [{}] }, reason)).toBe(
      false
    );
  }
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
  const state = {
    pinterestMediaId: "123",
    pinterestConnectionId: "connection",
    pinterestBoardId: "222",
    pinterestPolls: 1,
  };
  for (const reason of ["retryable-error", "expired-lease"] as const) {
    expect(canResumePublish("PINTEREST", state, reason)).toBe(true);
    for (const invalid of [
      { pinterestCreating: true },
      { pinterestCreating: false },
      { pinterestPolls: 30 },
      { pinterestMediaId: "../" },
      { pinterestConnectionId: "" },
      { pinterestBoardId: "other" },
    ]) {
      expect(
        canResumePublish("PINTEREST", { ...state, ...invalid }, reason)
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
