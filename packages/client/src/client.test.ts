import { NotFoundError } from "@delulu/contracts";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createApiClient } from "./client.js";
import { runEffect } from "./effect.js";
import { createConnectionEffects } from "./resources/connections.js";

const fetchMock = vi.fn();

describe("createApiClient", () => {
  beforeAll(() => vi.stubGlobal("fetch", fetchMock));
  beforeEach(() => fetchMock.mockReset());
  afterAll(() => vi.unstubAllGlobals());

  it("derives routes from the contract and gets a fresh token per request", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json(
        {
          user: {
            id: "usr_1",
            externalId: "external_1",
            email: "person@example.com",
            name: "Person",
            imageUrl: null,
          },
          personalWorkspace: null,
        },
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    let tokenCount = 0;
    const client = createApiClient({
      baseUrl: "https://api.example.com",
      getToken: () => `token-${++tokenCount}`,
    });

    const first = await runEffect(client.me.current());
    const second = await runEffect(client.me.current());

    expect(first.user.email).toBe("person@example.com");
    expect(second).toEqual(first);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0].toString()).toBe(
      "https://api.example.com/v1/me"
    );
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("authorization")
    ).toBe("Bearer token-1");
    expect(
      new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get("authorization")
    ).toBe("Bearer token-2");
  });

  it("loads one complete workspace directory and discards changing pages before a retry", async () => {
    const client = createApiClient({
      baseUrl: "https://api.example.com",
      getToken: () => "fixture",
    });
    const resources = createConnectionEffects({ client });
    const all = resources.all("workspace_a");
    expect(all.queryKey).not.toEqual(
      resources.list("workspace_a", { limit: 100 }).queryKey
    );
    expect(all.queryKey).not.toEqual(resources.all("workspace_b").queryKey);
    const page = (id: string, offset: number, total = 2) =>
      Response.json({
        data: [
          {
            id,
            profileId: id,
            platform: "LINKEDIN",
            username: null,
            displayName: null,
            expiresAt: null,
            profileImage: null,
          },
        ],
        offset,
        total,
        limit: 1,
      });
    fetchMock
      .mockResolvedValueOnce(page("first", 0))
      .mockResolvedValueOnce(page("first", 1))
      .mockResolvedValueOnce(page("first", 0))
      .mockResolvedValueOnce(page("second", 1));
    await expect(runEffect(all.effect())).rejects.toThrow(
      "changed during pagination"
    );
    const result = await runEffect(all.effect());
    expect(result.data.map((account) => account.id)).toEqual([
      "first",
      "second",
    ]);
    expect(result.total).toBe(2);
    expect(
      fetchMock.mock.calls.map((call) =>
        new URL(call[0].toString()).searchParams.get("offset")
      )
    ).toEqual([null, "1", null, "1"]);
  });

  it("decodes declared API errors as their tagged class", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json(
        {
          error: {
            code: "NotFoundError",
            message: "Missing post",
            details: { resource: "post" },
          },
        },
        { status: 404, headers: { "content-type": "application/json" } }
      )
    );
    const client = createApiClient({
      baseUrl: "https://api.example.com",
      getToken: () => "token",
    });

    await expect(
      runEffect(
        client.posts.get({ params: { workspaceId: "wrk_1", id: "post_1" } })
      )
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
