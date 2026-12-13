import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSharedPost } from "./use-shared-post";

const auth = vi.hoisted(() => ({
  getToken: vi.fn(async () => "session-token"),
  isLoaded: true,
  isSignedIn: false,
}));
vi.mock("@delulu/auth", () => ({ useAuth: () => auth }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

const preview = (signedIn: boolean) => ({
  workspaceName: "Studio",
  postId: "post_shared",
  postStatus: "draft",
  updatedAt: "2026-12-08T12:00:00.000Z",
  access: signedIn ? "workspace" : "anyone",
  expiresAt: "2026-12-15T12:00:00.000Z",
  channels: [
    {
      targetId: "target_shared",
      platform: "TWITTER",
      displayName: "Studio",
      username: "studio",
      profileImage: null,
      scheduledAt: null,
      status: "pending",
      segments: [{ text: "Review this draft", media: [] }],
    },
  ],
  comments: [],
});

describe("shared post contract decoding", () => {
  it.each([
    false,
    true,
  ])("exposes decoded content for signedIn=%s", async (signedIn) => {
    auth.isSignedIn = signedIn;
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
    const post = preview(signedIn);
    const fetch = vi.fn<
      (...args: Parameters<typeof globalThis.fetch>) => Promise<Response>
    >(async () => Response.json(post));
    vi.stubGlobal("fetch", fetch);

    const { result } = renderHook(() => useSharedPost("share-token"));

    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    expect(result.current.state).toEqual({ status: "ready", post });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0].toString()).toBe(
      `https://api.example.test/v1/${signedIn ? "" : "public/"}shares/share-token`
    );
    expect(auth.getToken).toHaveBeenCalledTimes(signedIn ? 1 : 0);
  });
});

it("does not restore private content when an older refresh completes after feedback is denied", async () => {
  auth.isSignedIn = true;
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
  let finish!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(preview(true)))
    .mockReturnValueOnce(delayed)
    .mockResolvedValueOnce(
      Response.json(
        {
          error: {
            code: "ForbiddenError",
            message: "Members only",
            details: {},
          },
        },
        { status: 403 }
      )
    );
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useSharedPost("share-token"));
  await waitFor(() => expect(result.current.state.status).toBe("ready"));
  const refresh = result.current.reload();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  await act(async () => {
    await expect(
      result.current.addComment({ body: "Review", authorName: "Tester" })
    ).rejects.toMatchObject({ _tag: "ForbiddenError" });
  });
  expect(result.current.state).toEqual({ status: "forbidden" });
  await act(async () => {
    finish(Response.json(preview(true)));
    await refresh;
  });
  expect(result.current.state).toEqual({ status: "forbidden" });
});
