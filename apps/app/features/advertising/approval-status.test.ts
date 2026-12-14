import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useApprovalStatus, validApproval } from "./approval-status";

const approved = {
  status: "approved" as const,
  approvedAt: "2026-12-13T04:32:00Z",
  expiresAt: "2026-12-13T04:47:00Z",
  revokedAt: null,
  revokedBy: null,
};
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("expires an open review at the deadline and cancels a replaced deadline", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(approved.approvedAt));
  const { result, rerender, unmount } = renderHook(
    (row) => useApprovalStatus(row),
    { initialProps: approved }
  );
  act(() => {
    vi.advanceTimersByTime(899_999);
  });
  expect(result.current).toBe("approved");
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(result.current).toBe("expired");
  rerender({
    ...approved,
    approvedAt: approved.expiresAt,
    expiresAt: "2026-12-13T05:02:00Z",
  });
  expect(result.current).toBe("approved");
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("rejects incomplete or contradictory receipts even with an approved status", () => {
  expect(validApproval(approved)).toBe(true);
  for (const patch of [
    { expiresAt: "invalid" },
    { expiresAt: approved.approvedAt },
    { revokedBy: "admin" },
    { usedAt: approved.approvedAt },
    { status: "revoked" as const },
    { status: "used" as const },
  ]) {
    expect(validApproval({ ...approved, ...patch })).toBe(false);
  }
});
