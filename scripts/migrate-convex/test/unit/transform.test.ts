import { beforeAll, describe, expect, it } from "vitest";
import { parseSnapshotBuffer } from "../../src/snapshot/reader";
import { TransformFatal } from "../../src/transform/context";
import { COUNTER } from "../../src/transform/counters";
import {
  runTransform,
  type TransformResult,
} from "../../src/transform/pipeline";
import { buildSnapshotZip } from "../fixtures/builder";
import {
  channelSettingsSnapshot,
  legacyTables,
  linkedInSnapshot,
  T,
  tikTokSnapshot,
  titledPostSnapshot,
} from "../fixtures/legacy-data";

const PUBLISH_JOB_KEY = /^publish-target:post_target_/;
const POST_ID = /^post_/;
const COLLISION = /collision/i;

const transform = async () =>
  runTransform(
    await parseSnapshotBuffer(Buffer.from(buildSnapshotZip(legacyTables)))
  );

const postByLegacy = (result: TransformResult, legacy: string) =>
  result.ctx.load.posts.find((p) => p.legacyConvexId === legacy);

const groupsOf = (content: string) =>
  JSON.parse(content).groups as {
    isDefault: boolean;
    segments: { text: string; media: { id: string }[] }[];
  }[];

describe("runTransform (golden fixture)", () => {
  let result: TransformResult;
  beforeAll(async () => {
    result = await transform();
  });

  it("decodes cleanly", () => {
    expect(result.data.decodeErrors).toEqual([]);
  });

  it("builds the identity spine (users + personal workspaces + owner members)", () => {
    const load = result.ctx.load;
    expect(load.users).toHaveLength(5);
    expect(load.workspaces).toHaveLength(6); // 5 personal + 1 org
    expect(load.workspaces.filter((w) => w.isPersonal)).toHaveLength(5);
    expect(load.workspaceMembers).toHaveLength(8); // 5 owners + 3 org members
  });

  it("maps roles: creator→owner, admin→admin, member→editor; no viewers", () => {
    const roles = new Map(
      result.ctx.roleAudit.map((r) => [r.email, r.newRole])
    );
    expect(roles.get("carol@example.com")).toBe("owner");
    expect(roles.get("dave@example.com")).toBe("admin");
    expect(roles.get("erin@example.com")).toBe("editor");
    expect(
      result.ctx.load.workspaceMembers.some((m) => m.role === "viewer")
    ).toBe(false);
  });

  it("prepends title for unpublished posts and drops it for published", () => {
    const draft = postByLegacy(result, "post_alice_draft");
    expect(groupsOf(draft!.content)[0].segments[0].text).toBe(
      "My Title\n\nhello world"
    );
    const published = postByLegacy(result, "post_acme_published");
    expect(groupsOf(published!.content)[0].segments[0].text).toBe(
      "published body"
    );
  });

  it("creates a distinct group for distinct alternativeContent and collapses identical", () => {
    const distinct = postByLegacy(result, "post_alice_alt_distinct");
    expect(groupsOf(distinct!.content)).toHaveLength(2);
    const identical = postByLegacy(result, "post_alice_alt_identical");
    expect(groupsOf(identical!.content)).toHaveLength(1);
  });

  it("synthesizes an empty segment for empty content", () => {
    const empty = postByLegacy(result, "post_alice_empty");
    const groups = groupsOf(empty!.content);
    expect(groups[0].segments).toEqual([{ text: "", media: [] }]);
  });

  it("computes post status from targets + review overlay", () => {
    const status = (legacy: string) => postByLegacy(result, legacy)?.status;
    expect(status("post_alice_draft")).toBe("draft");
    expect(status("post_alice_scheduled")).toBe("scheduled");
    expect(status("post_acme_published")).toBe("published");
    expect(status("post_alice_processing")).toBe("failed");
    expect(status("post_acme_review_pending")).toBe("pending_review");
  });

  it("maps published/failed targets and marks PROCESSING failed with the interruption error", () => {
    const targets = result.ctx.load.postTargets;
    const published = targets.find((t) => t.platformPostId === "tw123");
    expect(published?.status).toBe("published");
    const processing = targets.filter((t) =>
      t.error?.includes("interrupted by the platform migration")
    );
    expect(processing).toHaveLength(1);
    expect(processing[0].status).toBe("failed");
  });

  it("emits a jobs row for the pending scheduled target only", () => {
    expect(result.ctx.load.jobs).toHaveLength(1);
    expect(result.ctx.load.jobs[0].idempotencyKey).toMatch(PUBLISH_JOB_KEY);
  });

  it("synthesizes a placeholder automation for a connection with only contacts", () => {
    const placeholder = result.ctx.load.automations.find(
      (a) => a.name === "Imported contacts"
    );
    expect(placeholder).toBeDefined();
    expect(placeholder?.enabled).toBe(false);
    expect(result.ctx.load.automationContacts).toHaveLength(2);
  });

  it("remaps pendingPostIds and drops dangling ones", () => {
    const auto = result.ctx.load.automations.find(
      (a) => a.legacyConvexId === "auto_alice_ig"
    );
    const triggers = JSON.parse(auto!.triggers) as {
      pendingPostIds: string[];
    }[];
    expect(triggers[0].pendingPostIds).toHaveLength(1); // one remapped, one dangling dropped
    expect(triggers[0].pendingPostIds[0]).toMatch(POST_ID);
  });

  it("synthesizes one subscription per user, defaulting to FREE", () => {
    expect(result.ctx.load.subscriptions).toHaveLength(5);
    expect(result.ctx.counters.get(COUNTER.subscriptionsFreeSynthesized)).toBe(
      3
    );
  });

  it("records the expected edge-case counters", () => {
    const c = result.ctx.counters;
    expect(c.get(COUNTER.postsTitlePrepended)).toBe(1);
    expect(c.get(COUNTER.postsTitleDropped)).toBe(1);
    expect(c.get(COUNTER.altContentDistinct)).toBe(1);
    expect(c.get(COUNTER.altContentCollapsed)).toBe(1);
    expect(c.get(COUNTER.postsEmptyContent)).toBe(1);
    expect(c.get(COUNTER.targetsProcessingInterrupted)).toBe(1);
    expect(c.get(COUNTER.jobsEmitted)).toBe(1);
    expect(c.get(COUNTER.automationsPlaceholderCreated)).toBe(1);
    expect(c.get(COUNTER.automationPendingPostDropped)).toBe(1);
    expect(c.get(COUNTER.connectionsExpiresNulled)).toBe(1);
    expect(c.get(COUNTER.targetsSettingsTikTokFallback)).toBe(1);
    expect(c.get(COUNTER.mediaSynthesizedUnresolved)).toBe(1);
    expect(c.get(COUNTER.mediaSynthesizedCrossWorkspace)).toBe(1);
  });

  it("nulls a provider expiry that isn't a plausible epoch-ms timestamp", () => {
    const tiktok = result.ctx.load.connections.find(
      (c) => c.platform === "TIKTOK"
    );
    expect(tiktok?.expiresAt).toBeNull();
  });
});

describe("LinkedIn migration audiences", () => {
  const migrate = async (visibility?: string) => {
    const tables = linkedInSnapshot(visibility);
    return runTransform(
      await parseSnapshotBuffer(Buffer.from(buildSnapshotZip(tables)))
    );
  };
  it.each([
    "CONNECTIONS",
    "LOGGED_IN",
  ])("preserves a scheduled %s member post", async (visibility) => {
    const result = await migrate(visibility);
    const post = postByLegacy(result, "post_alice_scheduled");
    const target = result.ctx.load.postTargets.find(
      (row) => row.postId === post?.id
    );
    expect(JSON.parse(target!.settings)).toEqual({
      platform: "LINKEDIN",
      values: { visibility, disableResharing: true },
    });
  });
  it.each([
    "UNKNOWN",
    undefined,
  ])("stops before replacing an unsafe LinkedIn audience with public (%#)", async (visibility) => {
    await expect(migrate(visibility)).rejects.toThrow("LinkedIn");
  });
});
describe("runTransform billing selection", () => {
  it("keeps the active base plan when the user points at an add-on", async () => {
    const tables = structuredClone(legacyTables);
    const alice = tables.users.find(
      (user) =>
        typeof user === "object" &&
        user !== null &&
        "_id" in user &&
        user._id === "user_alice"
    );
    if (typeof alice !== "object" || alice === null) {
      throw new Error("fixture user is missing");
    }
    (alice as Record<string, unknown>).subscriptionId = "sub_alice_addon";

    const result = await runTransform(
      await parseSnapshotBuffer(Buffer.from(buildSnapshotZip(tables)))
    );
    const subscription = result.ctx.load.subscriptions.find(
      (row) =>
        row.billingOwnerUserId === result.ctx.userIdByLegacy.get("user_alice")
    );

    expect(subscription?.legacyConvexId).toBe("sub_alice_plan");
    expect(subscription?.plan).toBe("vibe");
    expect(
      result.ctx.load.subscriptionAddons.find(
        (row) => row.baseSubscriptionId === subscription?.id
      )
    ).toMatchObject({ addonKey: "sorted", status: "active" });
  });
});

describe("runTransform org handling", () => {
  it("drops a post whose org was deleted instead of failing", async () => {
    const withOrphan = {
      ...legacyTables,
      posts: [
        ...legacyTables.posts,
        {
          _id: "post_orphan_org",
          _creationTime: T,
          userId: "user_alice",
          organizationId: "org_deleted_does_not_exist",
          status: "SAVED",
          reviewStatus: "PENDING",
          isDeleted: false,
          privacyStatus: "PUBLIC",
          content: [{ order: 0, name: "d", text: "orphan", media: [] }],
          socialProviderIds: ["sp_alice_ig"],
          retryCount: 0,
          createdAt: T,
          updatedAt: T,
        },
      ],
    };
    const snapshot = await parseSnapshotBuffer(
      Buffer.from(buildSnapshotZip(withOrphan))
    );
    const result = await runTransform(snapshot);
    expect(
      result.ctx.load.posts.some((p) => p.legacyConvexId === "post_orphan_org")
    ).toBe(false);
    expect(result.ctx.counters.get(COUNTER.postsDroppedDeletedOrg)).toBe(1);
    // The other 9 golden posts still migrate.
    expect(result.ctx.load.posts).toHaveLength(9);
  });
});

describe("runTransform fatal invariants", () => {
  it("fails hard when a user has no externalId", async () => {
    const broken = {
      ...legacyTables,
      users: [
        ...legacyTables.users,
        {
          _id: "user_noext",
          _creationTime: 1,
          email: "x@y.z",
          name: "No Ext",
          usage: {},
          updatedAt: 1,
        },
      ],
    };
    const snapshot = await parseSnapshotBuffer(
      Buffer.from(buildSnapshotZip(broken))
    );
    await expect(runTransform(snapshot)).rejects.toBeInstanceOf(TransformFatal);
  });

  it("fails hard on a cross-owner (platform, profile_id) collision", async () => {
    const broken = {
      ...legacyTables,
      socialProviders: [
        ...legacyTables.socialProviders,
        {
          _id: "sp_bob_ig_dup",
          _creationTime: 1,
          userId: "user_bob",
          accessToken: "c",
          expiresIn: 2_000_000_000_000,
          profileId: "ig_alice", // same (INSTAGRAM, ig_alice) as alice → cross-owner
          fullName: "Bob",
          socialType: "INSTAGRAM",
          isActive: true,
          updatedAt: 1,
        },
      ],
    };
    const snapshot = await parseSnapshotBuffer(
      Buffer.from(buildSnapshotZip(broken))
    );
    await expect(runTransform(snapshot)).rejects.toThrow(COLLISION);
  });
});

describe("TikTok import consent", () => {
  const values = {
    privacy: "SELF_ONLY",
    allowComments: true,
    allowDuet: false,
    allowStitch: false,
    promotionContent: "NONE",
  };
  const migrate = async (settings?: unknown, legacy?: unknown) =>
    runTransform(
      await parseSnapshotBuffer(
        Buffer.from(buildSnapshotZip(tikTokSnapshot(settings, legacy)))
      )
    );
  it.each([
    [undefined, undefined],
    [{ ...values, privacy: "BAD" }, values],
    [{ ...values, promotionContent: "PAID" }, undefined],
    [undefined, { ...values, promotionContent: "PAID" }],
  ])("rejects ambiguous audience or disclosure before creating a public job (%#)", async (settings, legacy) => {
    await expect(migrate(settings, legacy)).rejects.toThrow("TikTok");
  });
  it("preserves creator settings over older defaults", async () => {
    const settings = {
      ...values,
      privacy: "FOLLOWER_OF_CREATOR",
      isAigc: true,
      allowStitch: true,
    };
    const result = await migrate(settings, values);
    const post = postByLegacy(result, "post_alice_scheduled");
    const target = result.ctx.load.postTargets.find(
      (row) => row.postId === post?.id
    );
    expect(JSON.parse(target!.settings)).toEqual({
      platform: "TIKTOK",
      values: settings,
    });
  });
});

describe.each(["YOUTUBE", "PINTEREST"] as const)("%s migration", (platform) => {
  const pin = platform === "PINTEREST";
  const settings = {
    privacy: "PRIVATE",
    madeForKids: true,
    hasPaidProductPlacement: false,
    containsSyntheticMedia: true,
    category: { id: "27", regionCode: "US" },
  };
  const migrate = async (tables: typeof legacyTables) =>
    runTransform(
      await parseSnapshotBuffer(Buffer.from(buildSnapshotZip(tables)))
    );
  it.each([
    "single",
    "mixed",
    "custom",
  ] as const)("preserves %s title, tags and disclosures without changing other captions", async (mode) => {
    const values = pin
      ? {
          boardId: "222",
          boardSectionId: "333",
          destinationLink: "https://example.test/film",
        }
      : settings;
    const result = await migrate(titledPostSnapshot(platform, values, mode));
    const post = postByLegacy(result, "post_alice_scheduled")!;
    const targets = result.ctx.load.postTargets.filter(
      (row) => row.postId === post.id
    );
    const groups = JSON.parse(post.content).groups as {
      id: string;
      isDefault: boolean;
      segments: unknown[];
    }[];
    const selected = targets.find(
      (row) => JSON.parse(row.settings).platform === platform
    )!;
    expect(JSON.parse(selected.settings).values).toEqual(values);
    expect(groups.find((g) => g.id === selected.groupId)).toMatchObject({
      isDefault: mode === "single",
      segments: [
        {
          title: mode === "custom" ? "Custom film" : "My film",
          tags: ["film", "ocean waves"],
          text: "Description",
        },
      ],
    });
    if (mode !== "single") {
      const ig = targets.find(
        (row) => JSON.parse(row.settings).platform === "INSTAGRAM"
      )!;
      expect(groups.find((g) => g.id === ig.groupId)?.segments).toEqual([
        { text: "My film\n\nDescription", media: [] },
      ]);
    }
  });
  if (pin) {
    it.each([
      { boardId: "other" },
      { boardId: "222", boardSectionId: "bad" },
      { boardId: "222", destinationLink: "file:///local" },
    ])("rejects invalid explicit Pinterest destinations (%#)", async (values) => {
      await expect(
        migrate(titledPostSnapshot(platform, values))
      ).rejects.toThrow("Pinterest");
    });
    return;
  }
  it.each([
    { ...settings, privacy: "BAD" },
    { ...settings, category: { id: "oops", regionCode: "US" } },
    { privacy: "UNLISTED" },
  ])("never replaces invalid per-channel choices with public defaults (%#)", async (values) => {
    await expect(migrate(titledPostSnapshot(platform, values))).rejects.toThrow(
      "YouTube"
    );
  });
});

describe("Threads migration", () => {
  const migrate = async (settings?: unknown, type?: string) =>
    runTransform(
      await parseSnapshotBuffer(
        Buffer.from(
          buildSnapshotZip(channelSettingsSnapshot("THREADS", settings, type))
        )
      )
    );
  const valid = {
    replyControl: "mentioned",
    topicTag: "New work",
    previewLink: "https://example.test/news",
  };
  it.each([
    [{ replyControl: "unknown" }, "THREADS"],
    [{ ...valid, topicTag: "bad." }, "THREADS"],
    [valid, "INSTAGRAM"],
  ] as const)("rejects ambiguous Threads settings before broadening replies (%#)", async (settings, type) => {
    await expect(migrate(settings, type)).rejects.toThrow("Threads");
  });
  it.each([
    valid,
    undefined,
  ])("preserves explicit controls and defaults only absent settings (%#)", async (settings) => {
    const result = await migrate(settings);
    const post = postByLegacy(result, "post_alice_scheduled");
    const target = result.ctx.load.postTargets.find(
      (row) => row.postId === post?.id
    );
    expect(JSON.parse(target!.settings)).toEqual({
      platform: "THREADS",
      values: settings ?? { replyControl: "everyone" },
    });
  });
});

describe("Bluesky migration", () => {
  const migrate = async (settings: unknown, type?: string) =>
    runTransform(
      await parseSnapshotBuffer(
        Buffer.from(
          buildSnapshotZip(channelSettingsSnapshot("BLUESKY", settings, type))
        )
      )
    );
  const postRef = {
    uri: "at://did:plc:abcdefghijklmnopqrstuvwx/app.bsky.feed.post/key",
    cid: "bafyreih2fjxi3rptqdgylg7e5hmjl6mcke7rn2b6cugzlqq3i4zu6rq52q",
  };
  const settings = {
    languages: ["en", "hi"],
    reference: { kind: "reply", root: postRef, post: postRef },
  };
  it.each([
    [{ ...settings, reference: { kind: "quote", post: postRef } }, "BLUESKY"],
    [{ ...settings, languages: ["en", "en"] }, "BLUESKY"],
    [{ ...settings, replyDisabled: "yes" }, "BLUESKY"],
    [settings, "TWITTER"],
  ] as const)("does not turn malformed settings into a standalone post (%#)", async (value, type) => {
    await expect(migrate(value, type)).rejects.toThrow("Bluesky");
  });
  it("retains the exact author, thread root, version and languages", async () => {
    const result = await migrate(settings);
    const post = postByLegacy(result, "post_alice_scheduled");
    const target = result.ctx.load.postTargets.find(
      (row) => row.postId === post?.id
    );
    expect(JSON.parse(target!.settings)).toEqual({
      platform: "BLUESKY",
      values: settings,
    });
  });
});
