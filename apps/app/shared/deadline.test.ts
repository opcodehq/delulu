import { afterEach, expect, it, vi } from "vitest";
import { watchDeadline } from "./deadline";

afterEach(() => {
  vi.useRealTimers();
});

it("rechecks on restore, expires once and releases the listeners", () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const stop = watchDeadline(Date.now() + 900_000, notify);
  try {
    vi.advanceTimersByTime(899_999);
    expect(notify).not.toHaveBeenCalled();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(notify).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(notify).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event("pageshow"));
    expect(notify).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    stop();
  }
});

it("reports a deadline passed during setup immediately", () => {
  const notify = vi.fn();
  const stop = watchDeadline(Date.now(), notify);
  expect(notify).toHaveBeenCalledTimes(1);
  stop();
});
