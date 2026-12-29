import { expect, it } from "vitest";
import { type CliRunner, withCliApi } from "./cli-fixture.js";
import { formatResult } from "./output.js";

const postId = "post_aaaaaaaaaaaa";
const revisionId = "post_revision_aaaaaaaaaaaa";
const nextRevision = "post_revision_bbbbbbbbbbbb";
const when = "2099-03-04T10:00:00.000Z";
const settings = {
  platform: "TWITTER",
  values: { replyRestriction: "everyone", replyToTweetId: "123" },
};
const segments = [
  {
    text: "Selected response",
    media: [{ id: "media_aaaaaaaaaaaa", altText: "Tree" }],
  },
];
const selected = {
  id: postId,
  workspaceId: "ws",
  status: "pending_review",
  source: "api",
  externalSubmissionId: null,
  createdAt: when,
  updatedAt: when,
  draftRevisionId: nextRevision,
  selectedRevisionId: revisionId,
  hasUnselectedChanges: true,
  groups: [
    {
      id: "a",
      isDefault: true,
      segments: [{ text: "Unapproved draft", media: [] }],
    },
  ],
  selectedGroups: [
    { id: "b", isDefault: false, segments: [{ text: "Unused", media: [] }] },
    { id: "a", isDefault: true, segments },
  ],
  targets: [
    {
      id: "t",
      groupId: "a",
      connectionId: "connection_x",
      settings,
      revisionId,
      scheduledAt: "2025-01-01T12:00:00Z",
      status: "pending",
      platformPostId: null,
      platformPostUrl: null,
      postedAt: null,
      error: null,
      attempts: 0,
    },
  ],
};
const pending = {
  postId,
  revisionId,
  id: "review_a",
  status: "pending",
  submittedByMemberId: "m",
  contentFingerprint: "fp",
  resolvedAt: null,
  resolvedByMemberId: null,
};

function withReview(
  check: (
    run: CliRunner,
    state: {
      post: typeof selected;
      review: typeof pending;
      writes: unknown[];
      reads: string[];
    }
  ) => Promise<void>
) {
  const state = {
    post: { ...selected },
    review: { ...pending },
    writes: [] as unknown[],
    reads: [] as string[],
  };
  return withCliApi(
    async (req, res) => {
      res.setHeader("content-type", "application/json");
      const path = new URL(req.url!, "http://localhost").pathname.replace(
        "/v1/workspaces/ws/",
        ""
      );
      if (req.method === "GET") {
        state.reads.push(path);
        if (path === "reviews" || path === "reviews/") {
          return res.end(
            JSON.stringify({
              data: [state.review],
              limit: 10,
              offset: 0,
              total: 1,
            })
          );
        }
        if (path === "reviews/posts/" + postId) {
          return res.end(JSON.stringify(state.review));
        }
        if (path === "posts/" + postId) {
          return res.end(JSON.stringify(state.post));
        }
      }
      if (req.method === "POST" && path === "reviews/posts/" + postId) {
        let raw = "";
        for await (const chunk of req) {
          raw += chunk;
        }
        const body = JSON.parse(raw);
        state.writes.push(body);
        if (body.action === "approve") {
          state.review.status = "approved";
        } else if (body.action === "withdraw" || body.action === "reject") {
          state.review.status = "rejected";
        }
        return res.end(JSON.stringify(state.review));
      }
      res.writeHead(404).end();
    },
    (run) => check(run, state)
  );
}

it("previews only selected segments with the exact destination and settings", async () => {
  await withReview(async (run, state) => {
    const queue = JSON.parse((await run("reviews")).stdout);
    expect(queue.data[0].revisionId).toBe(revisionId);
    const { stdout } = await run("review", postId, "--preview");
    const result = JSON.parse(stdout);
    expect(result.data).toMatchObject({
      postId,
      revisionId,
      deliveries: [
        {
          connectionId: "connection_x",
          groupId: "a",
          settings,
          segments,
          scheduledAt: selected.targets[0]!.scheduledAt,
        },
      ],
    });
    expect(stdout).not.toContain("Unapproved draft");
    expect(stdout).not.toContain("Unused");
    const pretty = formatResult(result, "pretty");
    expect(pretty).toContain("Selected response");
    expect(pretty).toContain("replyToTweetId: 123");
    expect(pretty).not.toContain("[object Object]");
    expect(state.writes).toEqual([]);
  });
}, 15_000);

// One CLI launch per case, so a slow runner cannot use up a shared time limit.
it.each([
  { name: "approval without a revision", args: ["--approve"] },
  { name: "rejection without a revision", args: ["--reject", "change"] },
  {
    name: "submission with a revision",
    args: ["--submit", "--revision", revisionId],
  },
  { name: "preview combined with approval", args: ["--preview", "--approve"] },
  {
    name: "rejection with a missed-time option",
    args: ["--reject", "change", "--revision", revisionId, "--missed-now"],
  },
  {
    name: "two missed-time options",
    args: [
      "--approve",
      "--revision",
      revisionId,
      "--missed-now",
      "--missed-at",
      when,
    ],
  },
  {
    name: "a missed time in the past",
    args: [
      "--approve",
      "--revision",
      revisionId,
      "--missed-at",
      "2020-01-01T00:00:00Z",
    ],
  },
  {
    name: "a missed time without a time zone",
    args: [
      "--approve",
      "--revision",
      revisionId,
      "--missed-at",
      "2099-03-04T10:00",
    ],
  },
])("refuses $name before HTTP", async ({ args }) => {
  await withReview(async (run, state) => {
    await expect(run("review", postId, ...args)).rejects.toMatchObject({
      code: 2,
    });
    expect(state.writes).toEqual([]);
    expect(state.reads).toEqual([]);
  });
}, 15_000);

it("binds decisions to the inspected revision and never replays an approval for its replacement", async () => {
  await withReview(async (run, state) => {
    const approve = () =>
      run(
        "review",
        postId,
        "--approve",
        "--revision",
        revisionId,
        "--missed-at",
        when
      );
    await approve();
    expect(JSON.parse((await approve()).stdout).summary.replayed).toBe(true);
    state.review = { ...pending, revisionId: nextRevision };
    await expect(approve()).rejects.toMatchObject({
      code: 6,
      stderr: expect.stringContaining("requested revision"),
    });
    await run(
      "review",
      postId,
      "--reject",
      "Fix title",
      "--revision",
      nextRevision
    );
    state.review = { ...pending };
    await run(
      "review",
      postId,
      "--approve",
      "--revision",
      revisionId,
      "--missed-now"
    );
    expect(state.writes).toEqual([
      {
        action: "approve",
        expectedRevisionId: revisionId,
        missedSlot: "reschedule",
        scheduledAt: when,
      },
      {
        action: "reject",
        reason: "Fix title",
        expectedRevisionId: nextRevision,
      },
      {
        action: "approve",
        expectedRevisionId: revisionId,
        missedSlot: "publish_now",
      },
    ]);
  });
}, 20_000);

it("withholds inconsistent review data across selection and workspace changes", async () => {
  await withReview(async (run, state) => {
    for (const patch of [
      { workspaceId: "other" },
      { id: "post_bbbbbbbbbbbb" },
      { status: "draft" },
      {
        selectedGroups: [
          ...selected.selectedGroups,
          selected.selectedGroups[1]!,
        ],
      },
      { selectedRevisionId: nextRevision },
      { selectedGroups: [] },
      { targets: [] },
      { targets: [{ ...selected.targets[0]!, revisionId: nextRevision }] },
    ]) {
      state.post = { ...selected, ...patch };
      await expect(run("review", postId, "--preview")).rejects.toMatchObject({
        code: 6,
        stderr: expect.stringContaining("requested revision"),
      });
    }
    expect(state.writes).toEqual([]);
  });
}, 20_000);

it("keeps submission, review notes and withdrawal independent of approval options", async () => {
  await withReview(async (run, state) => {
    await run("review", postId, "--submit");
    await run("review", postId, "--comment", "Check image");
    await run("review", postId, "--withdraw");
    expect(state.writes).toEqual([
      { action: "submit" },
      { action: "comment", comment: "Check image" },
      { action: "withdraw" },
    ]);
  });
}, 15_000);

it("reads only a selected delivery and skips reporting while pending", async () => {
  await withReview(async (run, state) => {
    const args = [
      "delivery",
      postId,
      "--revision",
      revisionId,
      "--target",
      "t",
    ];
    const { stdout } = await run(...args, "--metrics");
    expect(JSON.parse(stdout).data).toEqual({
      target: selected.targets[0],
      metrics: null,
      reporting: null,
    });
    expect(stdout).not.toContain("Unapproved draft");
    state.post.selectedRevisionId = nextRevision;
    await expect(run(...args)).rejects.toThrow();
    expect(state.reads).toEqual(["posts/" + postId, "posts/" + postId]);
    expect(state.writes).toEqual([]);
  });
}, 15_000);
