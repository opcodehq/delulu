import { cleanup, renderHook, waitFor } from "@testing-library/react";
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

describe("shared post contract decoding", () => {
  it.each([
    false,
    true,
  ])("exposes decoded content for signedIn=%s", async (signedIn) => {
    auth.isSignedIn = signedIn;
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
    const post = {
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
    };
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
