import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useFeatureFlag } from "@/shell/use-feature-flag";

vi.mock("@delulu/auth", () => ({
  useUser: () => ({
    user: { primaryEmailAddress: { emailAddress: "member@example.test" } },
  }),
}));

afterEach(cleanup);

describe("social connection availability", () => {
  it("keeps channel publishing hidden for ordinary members", () => {
    expect(
      renderHook(() => useFeatureFlag("channelMessages")).result.current
    ).toBe(false);
  });

  it("enables Twitter for ordinary members", () => {
    expect(renderHook(() => useFeatureFlag("twitter")).result.current).toBe(
      true
    );
  });

  it("keeps Google Business Profile hidden for ordinary members", () => {
    expect(
      renderHook(() => useFeatureFlag("googleBusiness")).result.current
    ).toBe(false);
  });

  it("keeps Snapchat hidden for ordinary members", () => {
    expect(renderHook(() => useFeatureFlag("snapchat")).result.current).toBe(
      false
    );
  });

  it("keeps unrelated features admin-only", () => {
    expect(renderHook(() => useFeatureFlag("affiliates")).result.current).toBe(
      false
    );
    expect(renderHook(() => useFeatureFlag("analytics")).result.current).toBe(
      false
    );
  });
});
