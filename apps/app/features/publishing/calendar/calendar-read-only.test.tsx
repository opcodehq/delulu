import {
  type CalendarEvent,
  EventCalendar,
} from "@delulu/design-system/components/event-calendar";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const event = (): CalendarEvent => {
  const start = new Date();
  start.setHours(12, 0, 0, 0);
  return {
    id: "scheduled-preview",
    title: "Scheduled review content",
    start,
    end: new Date(start.getTime() + 3_600_000),
    allDay: false,
  };
};

describe("calendar read-only interactions", () => {
  it("blocks empty-slot creation and dragging, then restores them when authoring is allowed", () => {
    const create = vi.fn();
    const events = [event()];
    const view = render(
      <EventCalendar
        events={events}
        initialView="month"
        onEventCreate={create}
        readOnly
      />
    );
    expect(screen.queryByRole("button", { name: "New event" })).toBeNull();
    const scheduled = screen
      .getByText("Scheduled review content")
      .closest("button")!;
    expect(scheduled.getAttribute("aria-disabled")).toBe("true");
    const today = view.container.querySelector('[data-today="true"]')!;
    fireEvent.click(today.firstElementChild!);
    expect(create).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(
      <EventCalendar
        events={events}
        initialView="month"
        onEventCreate={create}
        readOnly={false}
      />
    );
    expect(
      screen
        .getByText("Scheduled review content")
        .closest("button")!
        .getAttribute("aria-disabled")
    ).toBe("false");
    fireEvent.click(today.firstElementChild!);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("allows a supplied read-only preview without opening the built-in event editor", () => {
    const select = vi.fn();
    const events = [event()];
    const view = render(
      <EventCalendar
        events={events}
        initialView="agenda"
        onEventSelect={select}
        readOnly
      />
    );
    fireEvent.click(screen.getByText("Scheduled review content"));
    expect(select).toHaveBeenCalledWith(events[0]);
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(
      <EventCalendar events={events} initialView="agenda" readOnly />
    );
    fireEvent.click(screen.getByText("Scheduled review content"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
