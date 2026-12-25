// biome-ignore-all lint/suspicious/noExplicitAny: loosely typed JSON from the API
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Content } from "../shared/content.ts";
import type { Delivery } from "../shared/delulu.ts";
import { startDelulu } from "./fake-delulu.ts";
import { startApp, type TestApp } from "./harness.ts";

let delulu: Awaited<ReturnType<typeof startDelulu>>;
let t: TestApp;
let content: Content;

beforeAll(async () => {
  delulu = await startDelulu();
  t = await startApp(delulu.url);
});
afterAll(async () => {
  await t.stop();
  await delulu.stop();
});
beforeEach(async () => {
  await t.reset();
  delulu.state.posts.clear();
  delulu.state.creates.length = 0;
  delulu.state.reviewRequired = false;
  t.signIn();
  content = (
    await t.call<Content>("POST", "/api/content", {
      title: "Launch",
      stage: "created",
    })
  ).body;
});

const send = (input: Record<string, unknown> = {}) =>
  t.call<Delivery>("POST", `/api/content/${content.id}/deliveries`, {
    id: crypto.randomUUID(),
    mode: "publish_now",
    accountIds: [delulu.accountIds.instagram],
    text: "Out now",
    mediaIds: [],
    ...input,
  });
const stage = async () =>
  (await t.call<Content>("GET", `/api/content/${content.id}`)).body.stage;
const refresh = (id: string) =>
  t.call<Delivery>("POST", `/api/deliveries/${id}/refresh`);
const sync = () => t.call("POST", "/api/deliveries/sync");
const makeDue = () =>
  t.db.prepare("UPDATE deliveries SET checked_at = 0").run();
const setStatus = (status: string) => {
  for (const post of delulu.state.posts.values()) {
    post.status = status;
  }
};

describe("posting", () => {
  it("publishes, then follows the post until it is live", async () => {
    const { status, body } = await send();
    expect(status).toBe(201);
    expect(body).toMatchObject({
      state: "accepted",
      postStatus: "publishing",
      postUrl: `https://app.delulu.test/post/${body.postId}`,
      targets: [{ platform: "INSTAGRAM", name: "delulu" }],
    });
    expect(await stage()).toBe("scheduled");
    setStatus("published");
    // Checked moments ago, so another open tab does not ask again.
    expect((await sync()).body).toEqual({ changed: false });
    expect(await stage()).toBe("scheduled");
    await makeDue();
    expect((await sync()).body).toEqual({ changed: true });
    expect(await stage()).toBe("posted");
    await makeDue();
    expect((await sync()).body).toEqual({ changed: false });
  });

  it("leaves a card where the owner put it when nothing changed", async () => {
    const { body } = await send();
    await t.call("PATCH", `/api/content/${content.id}`, { stage: "created" });
    await refresh(body.id);
    expect(await stage()).toBe("created");
  });

  it("does not claim a post is scheduled while it waits for approval", async () => {
    delulu.state.reviewRequired = true;
    const { body } = await send();
    expect(body.postStatus).toBe("pending_review");
    expect(await stage()).toBe("created");
  });

  it("schedules at the chosen time and saves drafts in place", async () => {
    const scheduledAt = "2030-01-01T09:00:00.000Z";
    const scheduled = await send({ mode: "schedule", scheduledAt });
    expect(scheduled.body.scheduledAt).toBe(Date.parse(scheduledAt));
    const draft = await send({ mode: "draft" });
    expect(draft.body.postStatus).toBe("draft");
    expect((await send({ mode: "schedule" })).status).toBe(422);
  });

  it("finds a post whose reply was lost, for anyone on the team", async () => {
    delulu.state.loseNextReply = true;
    const { body } = await send();
    expect(body.state).toBe("unconfirmed");
    const blocked = await send();
    expect(blocked.body).toMatchObject({ error: { code: "send_unconfirmed" } });
    t.signIn("theo");
    expect((await refresh(body.id)).body.state).toBe("accepted");
    // Found by reading, so nothing was sent as Theo.
    expect(delulu.state.creates).toHaveLength(1);
  });

  it("repeats a request that never arrived, only as its sender", async () => {
    delulu.state.dropNext = true;
    const { body } = await send();
    t.signIn("theo");
    const other = await refresh(body.id);
    expect(other.status).toBe(403);
    expect(JSON.stringify(other.body)).toContain("Only Maya");
    expect(delulu.state.creates).toHaveLength(1);

    t.signIn("maya");
    // A refused repeat proves nothing about the first attempt.
    delulu.state.refuseNext = {
      status: 403,
      error: { code: "ForbiddenError", message: "No", details: {} },
    };
    expect((await refresh(body.id)).body.state).toBe("unconfirmed");
    expect((await refresh(body.id)).body.state).toBe("accepted");
    expect(delulu.state.posts.size).toBe(1);
    expect(delulu.state.creates).toHaveLength(3);
    expect(delulu.state.creates[2]).toEqual(delulu.state.creates[0]);
  });

  it("does not call a send refused while a repeat may still land", async () => {
    const id = crypto.randomUUID();
    const first = delulu.holdNext("refusal");
    const sending = send({ id });
    await first.reached;
    delulu.state.dropNext = true;
    expect((await refresh(id)).body.state).toBe("unconfirmed");
    first.now();
    expect((await sending).body.state).toBe("unconfirmed");
    expect((await send()).body).toMatchObject({
      error: { code: "send_unconfirmed" },
    });
  });

  it("shows why Delulu refused and lets the owner try again", async () => {
    delulu.state.refuseNext = {
      status: 422,
      error: {
        code: "ValidationError",
        message: "Invalid post",
        details: { issues: [{ path: "x", message: "Instagram needs media" }] },
      },
    };
    const refused = await send();
    expect(refused.body).toMatchObject({
      state: "rejected",
      error: "Instagram needs media",
    });
    expect((await send()).body.state).toBe("accepted");
    const { body } = await t.call<Delivery[]>(
      "GET",
      `/api/content/${content.id}/deliveries`
    );
    expect(body.map((item) => item.state)).toEqual(["accepted"]);
  });

  it("asks for a TikTok audience instead of choosing one", async () => {
    const accountIds = [delulu.accountIds.tiktok];
    const missing = await send({ accountIds });
    expect(missing.status).toBe(422);
    expect(delulu.state.creates).toHaveLength(0);
    await send({ accountIds, tikTokAudience: "SELF_ONLY" });
    expect(delulu.state.creates[0].targets[0].settings.values.privacy).toBe(
      "SELF_ONLY"
    );
  });

  it("posts as the person signed in, never for another workspace", async () => {
    t.signIn("theo");
    const { body } = await send();
    expect(body.state).toBe("accepted");
    const activity = await t.call(
      "GET",
      `/api/activity?subjectId=${content.id}`
    );
    expect(
      activity.body.data.find((item: any) => item.action === "sent").actor
    ).toMatchObject({ name: "Theo" });
    t.signIn("noor", "workspace_noor0000");
    expect((await send()).status).toBe(404);
    expect((await refresh(body.id)).status).toBe(404);
    await makeDue();
    expect((await sync()).body).toEqual({ changed: false });
    expect(delulu.state.creates).toHaveLength(1);
  });

  it("returns the first post when the browser repeats an attempt", async () => {
    const id = crypto.randomUUID();
    const [first, raced] = await Promise.all([send({ id }), send({ id })]);
    const again = await send({ id });
    expect([first.body.id, raced.body.id, again.body.id]).toEqual([id, id, id]);
    expect(again.body.state).toBe("accepted");
    const edited = await send({ id, text: "Changed my mind" });
    expect(edited.body).toMatchObject({ error: { code: "already_sent" } });
    expect(delulu.state.posts.size).toBe(1);
    // A new attempt is a new post.
    await send();
    expect(delulu.state.posts.size).toBe(2);
  });

  it("does not make room for another post while one may be live", async () => {
    delulu.state.loseNextReply = true;
    const { body } = await send();
    const dismiss = (query = "") =>
      t.call("DELETE", `/api/deliveries/${body.id}${query}`);
    expect((await dismiss()).body.error.code).toBe("may_be_live");
    expect((await send()).body).toMatchObject({
      error: { code: "send_unconfirmed" },
    });
    expect((await dismiss("?acceptDuplicate=true")).status).toBe(204);
    expect((await send()).body.state).toBe("accepted");
  });

  it("records who sent a recovered post, once", async () => {
    t.signIn("theo");
    delulu.state.loseNextReply = true;
    const { body } = await send();
    t.signIn("maya");
    await refresh(body.id);
    await refresh(body.id);
    const { body: activity } = await t.call(
      "GET",
      `/api/activity?subjectId=${content.id}`
    );
    expect(
      activity.data
        .filter((item: any) => item.action === "sent")
        .map((item: any) => [item.actor.name, item.detail])
    ).toEqual([["Theo", "delulu"]]);
  });

  it("recognises an attempt after the card and accounts changed", async () => {
    const id = crypto.randomUUID();
    await send({ id });
    await t.call("PATCH", `/api/content/${content.id}`, {
      title: "Renamed by a teammate",
      expectedVersion: content.version,
    });
    const before = delulu.state.requests;
    expect((await send({ id })).body).toMatchObject({ id, state: "accepted" });
    // Answered from the saved copy, so Delulu being down does not matter.
    expect(delulu.state.requests).toBe(before);
  });

  it("does not report a dismissed attempt as sent", async () => {
    const id = crypto.randomUUID();
    delulu.state.refuseNext = {
      status: 403,
      error: { code: "ForbiddenError", message: "No", details: {} },
    };
    await send({ id });
    await t.call("DELETE", `/api/deliveries/${id}`);
    expect((await send({ id })).body).toMatchObject({
      error: { code: "dismissed" },
    });
    expect(delulu.state.posts.size).toBe(0);
  });

  it("drops an answer that is older than one already saved", async () => {
    const { body } = await send();
    setStatus("scheduled");
    await refresh(body.id);
    const late = delulu.holdNext("read");
    const slow = refresh(body.id);
    await late.reached;
    setStatus("published");
    await refresh(body.id);
    await t.call("PATCH", `/api/content/${content.id}`, { stage: "created" });
    late.now();
    expect((await slow).body.postStatus).toBe("published");
    expect(await stage()).toBe("created");
  });

  it("keeps a manual move when two checks see the same new status", async () => {
    const { body } = await send();
    setStatus("published");
    const release = delulu.holdNext("read");
    const slow = refresh(body.id);
    await release.reached;
    await refresh(body.id);
    expect(await stage()).toBe("posted");
    await t.call("PATCH", `/api/content/${content.id}`, { stage: "created" });
    release.now();
    await slow;
    expect(await stage()).toBe("created");
  });

  it("reports a new time even when the status is the same", async () => {
    await send({ mode: "schedule", scheduledAt: "2030-01-01T09:00:00.000Z" });
    for (const post of delulu.state.posts.values()) {
      post.targets[0].scheduledAt = "2030-02-02T09:00:00.000Z";
    }
    await makeDue();
    expect((await sync()).body).toEqual({ changed: true });
  });

  it("lets only the newest post move the card", async () => {
    const older = await send({
      mode: "schedule",
      scheduledAt: "2030-01-01T09:00:00.000Z",
    });
    await new Promise((resolve) => setTimeout(resolve, 2));
    const newer = await send();
    setStatus("published");
    await refresh(newer.body.id);
    expect(await stage()).toBe("posted");
    setStatus("publishing");
    expect((await refresh(older.body.id)).body.postStatus).toBe("publishing");
    expect(await stage()).toBe("posted");

    // A later draft is not a post, so it does not hold the card.
    await t.call("PATCH", `/api/content/${content.id}`, { stage: "created" });
    await send({ mode: "draft" });
    setStatus("scheduled");
    await refresh(newer.body.id);
    expect(await stage()).toBe("scheduled");
  });

  it("asks again when an overlapping check saved an older answer", async () => {
    const { body } = await send();
    setStatus("failed");
    const early = delulu.holdNext("read");
    const slow = refresh(body.id);
    await early.reached;
    // Someone retries it in Delulu, and another check sees that first.
    setStatus("publishing");
    await refresh(body.id);
    setStatus("published");
    early.now();
    expect((await slow).body.postStatus).toBe("published");
  });

  it("notices when a failed post is retried in Delulu", async () => {
    await send();
    setStatus("failed");
    await makeDue();
    await sync();
    setStatus("published");
    await makeDue();
    expect((await sync()).body).toEqual({ changed: true });
    expect(await stage()).toBe("posted");
  });

  it("does not call a post missing when it could not look far enough", async () => {
    delulu.state.loseNextReply = true;
    const { body } = await send();
    const [saved] = delulu.state.posts.values();
    const bury = (count: number) => {
      for (let index = delulu.state.posts.size; index <= count; index += 1) {
        delulu.state.posts.set(`other-${index}`, {
          ...saved,
          id: `other_${index}`,
          externalSubmissionId: null,
          createdAt: new Date(Date.now() + 1000).toISOString(),
        });
      }
    };
    t.signIn("theo");
    bury(2000);
    const lost = await refresh(body.id);
    expect(JSON.stringify(lost.body)).toContain("Too many newer posts");
    for (let index = 1000; index <= 2000; index += 1) {
      delulu.state.posts.delete(`other-${index}`);
    }
    expect((await refresh(body.id)).body.state).toBe("accepted");
  });
});
