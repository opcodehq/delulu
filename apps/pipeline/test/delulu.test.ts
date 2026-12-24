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

  it("recovers a lost reply without posting twice", async () => {
    delulu.state.loseNextReply = true;
    const { body } = await send();
    expect(body.state).toBe("unconfirmed");
    const blocked = await send();
    expect(blocked.body).toMatchObject({ error: { code: "send_unconfirmed" } });

    // A refused repeat proves nothing about the first attempt.
    delulu.state.refuseNext = {
      status: 403,
      error: { code: "ForbiddenError", message: "No", details: {} },
    };
    expect((await refresh(body.id)).body.state).toBe("unconfirmed");

    const confirmed = await refresh(body.id);
    expect(confirmed.body.state).toBe("accepted");
    expect(delulu.state.posts.size).toBe(1);
    expect(delulu.state.creates).toHaveLength(3);
    expect(delulu.state.creates[2]).toEqual(delulu.state.creates[0]);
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
    expect(activity.body.data[0]).toMatchObject({
      action: "sent",
      actor: { name: "Theo" },
    });
    t.signIn("noor", "workspace_noor0000");
    expect((await send()).status).toBe(404);
    expect((await refresh(body.id)).status).toBe(404);
    await makeDue();
    expect((await sync()).body).toEqual({ changed: false });
    expect(delulu.state.creates).toHaveLength(1);
  });
});
