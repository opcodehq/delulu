import { expect, it } from "vitest";
import { makePostEdit } from "./post-edit.js";

const connections = [
  { id: "channel", platform: "YOUTUBE" },
  { id: "page", platform: "FACEBOOK" },
];
const media = [
  {
    id: "media_aaaaaaaaaaaa",
    thumbnailMediaId: "media_bbbbbbbbbbbb",
    altText: "Waves",
  },
];
const segment = { text: "Film", title: "Summer", tags: ["Festival"], media };
const current = {
  groups: [{ id: "default", isDefault: true, segments: [segment] }],
  draftVersion: 7,
  targets: [],
  draftTargets: [
    {
      connectionId: "channel",
      groupId: "default",
      scheduledAt: "2030-05-01T12:00:00Z",
      settings: {
        platform: "YOUTUBE",
        values: {
          privacy: "PRIVATE",
          madeForKids: true,
          category: { id: "27", regionCode: "US" },
        },
      },
    },
    {
      connectionId: "page",
      groupId: "default",
      scheduledAt: "2030-05-01T13:00:00Z",
      settings: {
        platform: "FACEBOOK",
        values: {
          privacy: "PUBLIC",
          destinationLink: "https://example.com/film",
        },
      },
    },
  ],
} as const;

it("keeps both target times and attachment metadata on caption edits", () => {
  for (const change of [
    { text: "New" },
    { text: "New", media: [{ id: media[0]!.id }] },
  ]) {
    const edit = makePostEdit(current, { connections, content: [change] });
    expect(edit).toMatchObject({
      expectedDraftVersion: 7,
      replaceSelectedRevision: false,
      groups: [{ segments: [{ ...segment, text: "New" }] }],
    });
    expect(edit.targets).toEqual(current.draftTargets);
  }
});
it("changes only the YouTube audience and keeps the Page destination", () => {
  const edit = makePostEdit(current, {
    connections,
    youtube: { privacy: "UNLISTED", madeForKids: false },
  });
  expect(edit.targets[0]?.settings.values).toEqual({
    privacy: "UNLISTED",
    madeForKids: false,
    category: { id: "27", regionCode: "US" },
  });
  expect(edit.targets[1]).toEqual(current.draftTargets[1]);
});
it("replaces the selected revision only for explicit scheduling or unscheduling", () => {
  for (const scheduledAt of [null, "2032-03-04T00:00:00Z"]) {
    const edit = makePostEdit(current, { connections, scheduledAt });
    expect(edit.replaceSelectedRevision).toBe(true);
    expect(edit.intent).toBe(scheduledAt ? "schedule" : "draft");
    expect(edit.targets.map((t) => t.scheduledAt)).toEqual([
      scheduledAt,
      scheduledAt,
    ]);
  }
});
it("rejects accidental segment loss and invalid replacement media", () => {
  expect(() => makePostEdit(current, { connections, content: [] })).toThrow(
    "number of segments"
  );
  expect(() =>
    makePostEdit(current, {
      connections,
      content: [{ text: "Film", media: [{ id: "temporary" }] }],
    })
  ).toThrow("not ready");
});

it("replaces the previous image when a frame is explicitly selected", () => {
  const edit = makePostEdit(current, {
    connections,
    content: [
      { text: "Film", media: [{ id: media[0]!.id, thumbnailTimestamp: 0 }] },
    ],
  });
  expect(edit.groups[0]?.segments[0]?.media).toEqual([
    { id: media[0]!.id, altText: "Waves", thumbnailTimestamp: 0 },
  ]);
});

it("preserves TikTok consent and disclosures across edits and guards new targets", () => {
  const values = {
    privacy: "SELF_ONLY",
    allowDuet: false,
    allowStitch: true,
    allowComments: true,
    isAigc: true,
    promotionContent: "SELF",
  } as const;
  const target = {
    ...current.draftTargets[0],
    settings: { platform: "TIKTOK", values },
  } as const;
  const draft = { ...current, draftTargets: [target] };
  const accounts = [{ id: "channel", platform: "TIKTOK" }];
  const edit = makePostEdit(draft, {
    connections: accounts,
    tiktok: { allowStitch: false },
  });
  expect(edit.targets).toEqual([
    {
      ...target,
      settings: {
        platform: "TIKTOK",
        values: { ...values, allowStitch: false },
      },
    },
  ]);
  expect(() =>
    makePostEdit(draft, {
      connections: accounts,
      tiktok: { promotionContent: "PAID" },
    })
  ).toThrow("Paid partnerships");
  expect(() =>
    makePostEdit(draft, {
      connections: [...accounts, { id: "other", platform: "TIKTOK" }],
    })
  ).toThrow("TikTok privacy");
});
