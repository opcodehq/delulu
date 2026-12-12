import { describe, expect, it } from "vitest";
import {
  decodePostContentForView,
  decodePostTargetPlanForView,
  decodePostTargetSettingsForView,
  postRequiresTarget,
} from "./posts";

describe("decodePostContentForView", () => {
  it("keeps pre-validation drafts with legacy-length group ids readable", () => {
    const content = decodePostContentForView({
      groups: [
        {
          id: "post_group_V2StGXR8_Z5jdHi6B-myW",
          isDefault: true,
          segments: [{ text: "Recovered draft", media: [] }],
        },
      ],
    });

    expect(content.groups[0]?.id).toBe("post_group_V2StGXR8_Z5jdHi6B-myW");
  });
});

describe("decodePostTargetSettingsForView", () => {
  it("fills defaults for directly-seeded targets with incomplete settings", () => {
    expect(
      decodePostTargetSettingsForView({
        platform: "LINKEDIN",
        values: {},
      })
    ).toEqual({
      platform: "LINKEDIN",
      values: { visibility: "PUBLIC" },
    });
  });

  it("drops legacy free-text Pinterest boards so the user must reselect one", () => {
    expect(
      decodePostTargetSettingsForView({
        platform: "PINTEREST",
        values: {
          boardId: "Recipes",
          boardSectionId: "Desserts",
          destinationLink: "https://shop.example.test/cake",
        },
      })
    ).toEqual({
      platform: "PINTEREST",
      values: { destinationLink: "https://shop.example.test/cake" },
    });
    expect(
      decodePostTargetSettingsForView({
        platform: "PINTEREST",
        values: { boardId: "Recipes", boardSectionId: "333" },
      })
    ).toEqual({ platform: "PINTEREST", values: {} });
  });
});

describe("decodePostTargetSettingsForView for Google Business Profile", () => {
  it("drops only unusable values and falls back to an update", () => {
    expect(
      decodePostTargetSettingsForView({
        platform: "GOOGLE_BUSINESS",
        values: {
          topicType: "PRODUCT",
          callToActionType: "LEARN_MORE",
          callToActionUrl: "javascript:alert(1)",
          eventStart: "2026-02-30T10:00",
          languageCode: "en-US",
        },
      })
    ).toEqual({
      platform: "GOOGLE_BUSINESS",
      values: {
        topicType: "STANDARD",
        callToActionType: "LEARN_MORE",
        languageCode: "en-US",
      },
    });
  });
});

describe("postRequiresTarget", () => {
  it("allows writing before an account is selected when saving a draft", () => {
    expect(postRequiresTarget("draft")).toBe(false);
    expect(postRequiresTarget("schedule")).toBe(true);
    expect(postRequiresTarget("publish_now")).toBe(true);
    expect(postRequiresTarget(undefined)).toBe(true);
  });
});

describe("backfilled draft target plans", () => {
  it("normalizes legacy provider defaults while preserving target selection and schedule", () => {
    expect(
      decodePostTargetPlanForView([
        {
          connectionId: "connection_legacy",
          groupId: "post_group_legacy",
          settings: { platform: "LINKEDIN", values: {} },
          scheduledAt: "2026-12-08T12:00:00+00:00",
        },
      ])
    ).toEqual([
      {
        connectionId: "connection_legacy",
        groupId: "post_group_legacy",
        settings: { platform: "LINKEDIN", values: { visibility: "PUBLIC" } },
        scheduledAt: "2026-12-08T12:00:00+00:00",
      },
    ]);
  });
});
