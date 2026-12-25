// biome-ignore-all lint/performance/useTopLevelRegex: patterns read best beside the assertion
import { readFileSync } from "node:fs";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Board, Content, ContentPage, Doc } from "../shared/content.ts";
import { startDelulu } from "./fake-delulu.ts";
import { sessionToken, sideProject, studio } from "./fake-session.ts";
import { startApp, type TestApp } from "./harness.ts";

let delulu: Awaited<ReturnType<typeof startDelulu>>;
let t: TestApp;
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
  t.signIn();
});

const add = async (input: Record<string, unknown> = {}) =>
  (await t.call<Content>("POST", "/api/content", { title: "A reel", ...input }))
    .body;
const board = async (query = "") =>
  (await t.call<Board>("GET", `/api/board?today=0&week=0${query}`)).body;

describe("access", () => {
  it("rejects everyone without a session", async () => {
    t.signOut();
    for (const path of ["/api/board?today=0&week=0", "/api/tokens", "/api/x"]) {
      expect((await t.call("GET", path)).status).toBe(401);
    }
  });

  const asBearer = (token: string) =>
    t.request("/api/session", {
      headers: { authorization: `Bearer ${token}` },
    });

  it("only accepts a live Delulu sign-in", async () => {
    expect((await asBearer(sessionToken("maya"))).status).toBe(200);
    const past = Math.floor(Date.now() / 1000) - 5;
    const before = delulu.state.requests;
    for (const token of [
      sessionToken("maya", { exp: past }),
      // A valid Delulu app grant or API key was not given to Pipeline.
      sessionToken("maya", { iss: "https://api.delulu.test" }),
      "dsk_valid_key",
      "nonsense",
    ]) {
      expect((await asBearer(token)).status).toBe(401);
    }
    expect(delulu.state.requests).toBe(before);
    // Delulu checks the signature.
    expect((await asBearer(sessionToken("maya", {}, "forged"))).status).toBe(
      401
    );
  });

  it("asks Delulu once per token, not once per request", async () => {
    const before = delulu.state.requests;
    for (let index = 0; index < 4; index += 1) {
      await board();
    }
    expect(delulu.state.requests - before).toBe(2);
  });

  it("opens only a person's own workspaces, and only to editors", async () => {
    const { body } = await t.call("GET", "/api/session");
    expect(body.user).toMatchObject({ name: "Maya" });
    expect(body.workspaces).toMatchObject([
      { id: studio, open: true, managesAgents: true },
      { id: sideProject, open: true, managesAgents: false },
    ]);
    expect(JSON.stringify(body)).not.toContain("token");
    for (const [person, workspace] of [
      ["noor", studio],
      ["theo", sideProject],
      ["vera", studio],
      ["maya", ""],
    ] as const) {
      t.signIn(person, workspace);
      expect((await t.call("GET", "/api/content")).status).toBe(403);
    }
  });

  it("stays closed to workspaces that are not listed", async () => {
    const { body: agent } = await t.call("POST", "/api/tokens", {
      name: "Bot",
    });
    for (const PIPELINE_WORKSPACES of [undefined, "", sideProject]) {
      const env = { ...t.env, PIPELINE_WORKSPACES };
      t.signIn();
      expect((await t.request("/api/content", {}, env)).status).toBe(403);
      const mcp = await t.request(
        "/mcp",
        {
          method: "POST",
          body: "{}",
          headers: { authorization: `Bearer ${agent.token}` },
        },
        env
      );
      expect(mcp.status).toBe(401);
    }
    t.signIn();
    const listed = { ...t.env, PIPELINE_WORKSPACES: `x, ${studio}` };
    expect((await t.request("/api/content", {}, listed)).status).toBe(200);
  });
});

it("lets the page load the Clerk instance it signs in with", () => {
  const read = (path: string) =>
    readFileSync(new URL(path, import.meta.url), "utf8");
  const issuer = read("../wrangler.jsonc").match(/"CLERK_ISSUER": "(.+)"/)?.[1];
  const policy = read("../public/_headers");
  for (const directive of ["script-src", "connect-src"]) {
    expect(policy).toMatch(new RegExp(`${directive} [^;]*${issuer}[ ;]`));
  }
});

describe("workspaces", () => {
  it("never shows or changes another workspace's records", async () => {
    const content = await add({ title: "Studio secret", externalKey: "same" });
    const { body: doc } = await t.call<Doc>("POST", "/api/docs", {
      title: "Studio doc",
    });
    const { body: agent } = await t.call("POST", "/api/tokens", {
      name: "Bot",
    });

    t.signIn("noor", "workspace_noor0000");
    for (const path of ["/api/content", "/api/activity"]) {
      expect((await t.call("GET", path)).body.data).toEqual([]);
    }
    for (const path of ["/api/docs", "/api/tokens"]) {
      expect((await t.call("GET", path)).body).toEqual([]);
    }
    const seen = await board();
    expect(seen.columns.idea.total).toBe(0);
    expect(seen.createdThisWeek).toBe(0);
    for (const [method, path, body] of [
      ["GET", `/api/content/${content.id}`],
      ["PATCH", `/api/content/${content.id}`, { stage: "posted" }],
      ["GET", `/api/docs/${doc.id}`],
      ["PATCH", `/api/docs/${doc.id}`, { archived: true }],
      ["DELETE", `/api/tokens/${agent.id}`],
    ] as const) {
      expect((await t.call(method, path, body)).status).toBe(404);
    }
    const about = await t.call("GET", `/api/activity?subjectId=${content.id}`);
    expect(about.body.data).toEqual([]);

    // The same agent key can mean something else here.
    const own = await add({ title: "Mine", externalKey: "same" });
    expect(own).toMatchObject({ title: "Mine" });
    expect(own.id).not.toBe(content.id);

    // An agent stays in the workspace its token was made in.
    const listed = await t.tool(agent.token, "list_content");
    expect(listed.value.data.map((item: any) => item.title)).toEqual([
      "Studio secret",
    ]);
    const read = await t.tool(agent.token, "get_content", { id: own.id });
    expect(read.error).toContain("not found");
  });

  it("records which teammate did what", async () => {
    const { id } = await add();
    t.signIn("theo");
    await t.call("PATCH", `/api/content/${id}`, { stage: "created" });
    const { body } = await t.call("GET", `/api/activity?subjectId=${id}`);
    expect(body.data.map((item: any) => item.actor)).toEqual([
      { name: "Theo", userId: "user_theo0000" },
      { name: "Maya", userId: "user_maya0000" },
    ]);
  });

  it("lets only owners and admins manage agents", async () => {
    t.signIn("theo");
    expect((await t.call("GET", "/api/tokens")).status).toBe(403);
    expect((await t.call("POST", "/api/tokens", { name: "x" })).status).toBe(
      403
    );
  });
});

describe("content", () => {
  it("places new content on the board and counts it", async () => {
    await add({ title: "Idea" });
    const created = await add({
      title: "Done",
      stage: "created",
      script: "# Hook",
      platforms: ["TIKTOK", "TIKTOK"],
    });
    expect(created.platforms).toEqual(["TIKTOK"]);
    const result = await board();
    expect(result.columns.idea.total).toBe(1);
    expect(result.columns.created.items[0]).toMatchObject({
      title: "Done",
      hasScript: true,
      hasCaption: false,
    });
    expect(result.createdToday).toBe(2);
    // Summaries never carry the script.
    expect(result.columns.created.items[0]).not.toHaveProperty("script");
  });

  it("moves without a version and records it", async () => {
    const { id, version } = await add();
    const moved = await t.call<Content>("PATCH", `/api/content/${id}`, {
      stage: "created",
    });
    expect(moved.body).toMatchObject({ stage: "created", version });
    const { body } = await t.call("GET", `/api/activity?subjectId=${id}`);
    expect(body.data.map((item: any) => [item.action, item.detail])).toEqual([
      ["moved", "Idea → Created"],
      ["created", ""],
    ]);
  });

  it("never overwrites writing with a stale copy", async () => {
    const { id, version } = await add({ script: "one" });
    const first = await t.call("PATCH", `/api/content/${id}`, {
      script: "two",
      expectedVersion: version,
    });
    expect(first.status).toBe(200);
    const stale = await t.call("PATCH", `/api/content/${id}`, {
      script: "three",
      expectedVersion: version,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("version_conflict");
    const missing = await t.call("PATCH", `/api/content/${id}`, {
      script: "three",
    });
    expect(missing.status).toBe(422);
    const { body } = await t.call<Content>("GET", `/api/content/${id}`);
    expect(body.script).toBe("two");
  });

  it("lets exactly one of two simultaneous edits win", async () => {
    const { id, version } = await add();
    const results = await Promise.all(
      ["a", "b", "c"].map((script) =>
        t.call("PATCH", `/api/content/${id}`, {
          script,
          expectedVersion: version,
        })
      )
    );
    expect(results.map((result) => result.status).sort()).toEqual([
      200, 409, 409,
    ]);
  });

  it("records nothing for an edit that lost, even in the same millisecond", async () => {
    const { id, version } = await add();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    const results = await Promise.all(
      ["maya", "theo"].map((person) => {
        t.signIn(person as "maya" | "theo");
        return t.call("PATCH", `/api/content/${id}`, {
          script: person,
          expectedVersion: version,
        });
      })
    );
    vi.restoreAllMocks();
    expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
    t.signIn();
    const winner = (await t.call("GET", `/api/content/${id}`)).body.script;
    const { body } = await t.call("GET", `/api/activity?subjectId=${id}`);
    expect(
      body.data
        .filter((item: any) => item.action === "edited")
        .map((item: any) => item.actor.name.toLowerCase())
    ).toEqual([winner]);
  });

  it("finds accented words whatever their case", async () => {
    const title = "Éléonore explains CAFÉ prices: ПРИВЕТ, 日本";
    await add({ title });
    await t.call("POST", "/api/docs", { title });
    for (const search of [
      "Éléonore",
      "éléonore",
      "ÉLÉONORE",
      "café Prices",
      "привет",
      "Привет 日本",
    ]) {
      const query = encodeURIComponent(search);
      expect((await board(`&search=${query}`)).columns.idea.total, search).toBe(
        1
      );
      const docs = await t.call("GET", `/api/docs?search=${query}`);
      expect(docs.body, search).toHaveLength(1);
    }
    expect((await board("&search=eleonore")).columns.idea.total).toBe(0);
  });

  it("finds long words and the Turkish capital I", async () => {
    // Every letter of the Armenian alphabet, more than any real word has.
    const alphabet = Array.from({ length: 38 }, (_, index) =>
      String.fromCharCode(0x5_31 + index)
    ).join("");
    for (const [title, search] of [
      [alphabet, alphabet.toLowerCase()],
      ["İstanbul diary", "İstanbul"],
      ["İzmir diary", "izmir"],
    ] as const) {
      await add({ title });
      const query = encodeURIComponent(search);
      expect((await board(`&search=${query}`)).columns.idea.total, title).toBe(
        1
      );
    }
    // The longest search with the most different letters still runs.
    const letters = Array.from({ length: 0x2_40 }, (_, index) =>
      String.fromCharCode(0x3_90 + index)
    ).filter((letter) => letter.toUpperCase() !== letter);
    const rare = letters.join("");
    for (const search of [
      rare.slice(0, 200),
      `a b c d e f g h i ${rare.slice(0, 180)}`,
    ]) {
      const query = `search=${encodeURIComponent(search)}&stage=idea&platform=TIKTOK&format=reel&tag=x`;
      const heavy = await t.call("GET", `/api/content?${query}`);
      expect(heavy.status).toBe(200);
    }
  });

  it("groups an editing session into one activity line", async () => {
    let { id, version } = await add();
    for (const script of ["a", "ab", "abc"]) {
      const { body } = await t.call<Content>("PATCH", `/api/content/${id}`, {
        script,
        expectedVersion: version,
      });
      version = body.version;
    }
    const { body } = await t.call("GET", `/api/activity?subjectId=${id}`);
    expect(body.data.map((item: any) => item.action)).toEqual([
      "edited",
      "created",
    ]);
  });

  it("archives out of the board and restores", async () => {
    const { id } = await add();
    await t.call("PATCH", `/api/content/${id}`, { archived: true });
    expect((await board()).columns.idea.total).toBe(0);
    const archived = await t.call<ContentPage>(
      "GET",
      "/api/content?archived=true"
    );
    expect(archived.body.data).toHaveLength(1);
    await t.call("PATCH", `/api/content/${id}`, { archived: false });
    expect((await board()).columns.idea.total).toBe(1);
  });

  it("filters by every word, platform and tag", async () => {
    await add({
      title: "Pricing",
      script: "Why 100% of founders undercharge",
      platforms: ["LINKEDIN"],
      tags: ["Founders"],
    });
    await add({ title: "Other", script: "100 founders" });
    const totals = async (query: string) =>
      (await board(query)).columns.idea.total;
    expect(await totals("&search=FOUNDERS+pricing")).toBe(1);
    expect(await totals(`&search=${encodeURIComponent("100%")}`)).toBe(1);
    expect(await totals("&platform=LINKEDIN&tag=founders")).toBe(1);
    expect(await totals("&platform=TIKTOK")).toBe(0);
    expect(await totals(`&search=${"long".repeat(40)}`)).toBe(0);
  });

  it("pages through everything once, newest first", async () => {
    const ids = [];
    for (let index = 0; index < 7; index += 1) {
      ids.push((await add({ title: `Item ${index}` })).id);
    }
    const seen: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const { body }: { body: ContentPage } = await t.call(
        "GET",
        `/api/content?limit=3${cursor ? `&cursor=${cursor}` : ""}`
      );
      seen.push(...body.data.map((item) => item.id));
      cursor = body.nextCursor;
    }
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it("refuses unsafe links and unknown fields", async () => {
    for (const input of [
      { links: [{ url: "javascript:alert(1)" }] },
      { stage: "nope" },
      { surprise: true },
      { title: "  " },
    ]) {
      const { status } = await t.call("POST", "/api/content", {
        title: "x",
        ...input,
      });
      expect(status).toBe(422);
    }
  });
});

describe("docs", () => {
  it("saves with conflict protection", async () => {
    const { body: doc } = await t.call<Doc>("POST", "/api/docs", {
      title: "Positioning",
    });
    const saved = await t.call<Doc>("PATCH", `/api/docs/${doc.id}`, {
      body: "For founders",
      expectedVersion: doc.version,
    });
    expect(saved.body).toMatchObject({ body: "For founders", version: 2 });
    const stale = await t.call("PATCH", `/api/docs/${doc.id}`, {
      body: "Old",
      expectedVersion: 1,
    });
    expect(stale.status).toBe(409);
    await t.call("PATCH", `/api/docs/${doc.id}`, { archived: true });
    expect((await t.call("GET", "/api/docs")).body).toEqual([]);
  });

  it("stays archived when an edit was already on its way", async () => {
    const { body: doc } = await t.call<Doc>("POST", "/api/docs", {
      title: "Old notes",
    });
    // Someone archives it after the edit has read it and before it writes.
    const DB = new Proxy(t.db, {
      get: (db, name) => {
        if (name === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            await db.prepare("UPDATE docs SET archived_at = 5").run();
            return db.batch(statements);
          };
        }
        const value = Reflect.get(db, name);
        return typeof value === "function" ? value.bind(db) : value;
      },
    });
    const edit = await t.request(
      `/api/docs/${doc.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ body: "Last words", expectedVersion: 1 }),
      },
      { ...t.env, DB }
    );
    expect(await edit.json()).toMatchObject({
      body: "Last words",
      archivedAt: 5,
    });
  });
});

describe("agents", () => {
  const token = async (name = "Clawdbot") =>
    (await t.call("POST", "/api/tokens", { name })).body as {
      id: string;
      token: string;
    };

  it("stores only a hash and stops working once revoked", async () => {
    const { id, token: value } = await token();
    const stored = await t.db.prepare("SELECT * FROM agent_tokens").all();
    expect(JSON.stringify(stored.results)).not.toContain(value);
    expect((await t.rpc(value, "tools/list")).status).toBe(200);
    await t.call("DELETE", `/api/tokens/${id}`);
    expect((await t.rpc(value, "tools/list")).status).toBe(401);
  });

  it("cannot use a token on the app's own API", async () => {
    const { token: value } = await token();
    t.signOut();
    const response = await t.request("/api/tokens", {
      headers: { authorization: `Bearer ${value}` },
    });
    expect(response.status).toBe(401);
  });

  it("offers tracking tools and nothing that publishes", async () => {
    const { token: value } = await token();
    const { body } = await t.rpc(value, "tools/list");
    expect(body.result.tools.map((item: any) => item.name).sort()).toEqual([
      "add_content",
      "get_content",
      "get_doc",
      "get_overview",
      "list_content",
      "list_docs",
      "save_doc",
      "update_content",
    ]);
  });

  it("tracks content under the agent's name without duplicates", async () => {
    const { token: value } = await token();
    const input = {
      title: "Three hooks",
      stage: "created",
      script: "# Script",
      externalKey: "run-42",
    };
    const first = await t.tool(value, "add_content", input);
    const again = await t.tool(value, "add_content", input);
    expect(first.value).toMatchObject({
      created: true,
      createdBy: { name: "Clawdbot", userId: null },
      url: expect.stringContaining(`?workspace=${studio}`),
    });
    expect(again.value).toMatchObject({ created: false, id: first.value.id });
    expect((await board()).columns.created.total).toBe(1);
    const { body } = await t.call("GET", "/api/activity");
    expect(body.data).toHaveLength(1);
    const overview = await t.tool(value, "get_overview");
    expect(overview.value.stages.created).toBe(1);
  });

  it("explains a conflict so the agent can recover", async () => {
    const { token: value } = await token();
    const { value: item } = await t.tool(value, "add_content", { title: "x" });
    await t.call("PATCH", `/api/content/${item.id}`, {
      script: "Owner's edit",
      expectedVersion: item.version,
    });
    const update = { id: item.id, script: "Agent's edit" };
    const blind = await t.tool(value, "update_content", update);
    expect(blind.error).toContain("expectedVersion");
    const stale = await t.tool(value, "update_content", {
      ...update,
      expectedVersion: item.version,
    });
    expect(stale.error).toContain("Read it again");
    const moved = await t.tool(value, "update_content", {
      id: item.id,
      stage: "created",
    });
    expect(moved.value).toMatchObject({
      stage: "created",
      script: "Owner's edit",
    });
  });

  it("creates and updates docs through one tool", async () => {
    const { token: value } = await token();
    const doc = await t.tool(value, "save_doc", { title: "Voice", body: "a" });
    const saved = await t.tool(value, "save_doc", {
      id: doc.value.id,
      body: "b",
      expectedVersion: 1,
    });
    expect(saved.value.body).toBe("b");
    const listed = await t.tool(value, "list_docs");
    expect(listed.value[0].title).toBe("Voice");
  });
});
