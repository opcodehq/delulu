import { expect, it } from "vitest";
import { canResumePublish } from "./publish-recovery";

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
  const state = { youtubeUploadUrl: "https://upload.example/session" };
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
