import { Button } from "@delulu/design-system/components/ui/button";
import { Calendar } from "@delulu/design-system/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@delulu/design-system/components/ui/popover";
import { cn } from "@delulu/design-system/lib/utils";
import { Icon } from "@delulu/design-system/providers/icon";
import { ArrowDown01Icon, Tick02Icon } from "@delulu/icons";
import { format, isSameDay, startOfToday } from "date-fns";
import { type ReactNode, useState } from "react";
import { combine, scheduleLabel, suggestedTimes } from "../lib/schedule.ts";
import { clockTime } from "../lib/time.ts";
import { rowTriggerStyle } from "./choice-menu.tsx";

export type When =
  | { readonly mode: "publish_now" | "draft" }
  | { readonly mode: "schedule"; readonly time: Date };

const whenLabel = (when: When) =>
  when.mode === "schedule"
    ? scheduleLabel(when.time)
    : when.mode === "draft"
      ? "Save as draft"
      : "Now";

const Option = ({
  selected,
  detail,
  onClick,
  children,
}: {
  selected: boolean;
  detail?: string;
  onClick: () => void;
  children: ReactNode;
}) => (
  <button
    aria-pressed={selected}
    className="flex h-[var(--control-height,2.25rem)] w-full items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
    onClick={onClick}
    type="button"
  >
    <span className="flex-1">{children}</span>
    {detail && (
      <span className="text-muted-foreground text-xs tabular-nums">
        {detail}
      </span>
    )}
    <Icon
      className={cn("text-primary", !selected && "invisible")}
      icon={Tick02Icon}
      size={15}
    />
  </button>
);

const CustomTime = ({
  initial,
  onDone,
}: {
  initial: Date;
  onDone: (time: Date) => void;
}) => {
  const [day, setDay] = useState(initial);
  const [clock, setClock] = useState(format(initial, "HH:mm"));
  const time = combine(day, clock);
  const usable = time.getTime() > Date.now();
  return (
    <>
      <Calendar
        classNames={{
          head_cell:
            "w-9 font-normal text-muted-foreground text-xs max-md:w-11",
          day: "flex size-9 items-center justify-center rounded-md text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring max-md:size-11",
          day_today: "font-semibold text-primary",
          day_selected:
            "bg-primary text-primary-foreground hover:bg-primary focus-visible:ring-offset-1",
          row: "mt-0.5 flex w-full",
          // Days outside the month are empty, so the cell holds the width.
          cell: "w-9 p-0 max-md:w-11",
          month: "flex flex-col gap-2",
          caption: "relative flex h-8 items-center justify-center max-md:h-11",
          nav_button:
            "flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring max-md:size-11",
          nav_button_previous: "absolute left-0",
          nav_button_next: "absolute right-0",
        }}
        defaultMonth={day}
        disabled={{ before: startOfToday() }}
        initialFocus
        mode="single"
        onSelect={(next) => next && setDay(next)}
        required
        selected={day}
        showOutsideDays={false}
      />
      <div className="flex items-center gap-2 border-t p-2">
        <input
          aria-label="Time"
          className="h-[var(--control-height,2.25rem)] min-w-0 flex-1 rounded-md bg-transparent px-2 text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:text-base"
          onChange={(event) => setClock(event.target.value)}
          type="time"
          value={clock}
        />
        <Button disabled={!usable} onClick={() => onDone(time)} type="button">
          {usable || Number.isNaN(time.getTime()) ? "Set time" : "Already past"}
        </Button>
      </div>
    </>
  );
};

/** One row that says when a post goes out, and opens the ways to change it. */
export const WhenPicker = ({
  value,
  onChange,
}: {
  value: When;
  onChange: (when: When) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const pick = (when: When) => {
    onChange(when);
    setOpen(false);
  };
  const times = suggestedTimes(new Date());
  const chosen = value.mode === "schedule" ? value.time : null;
  const isSuggested = times.some(
    ({ time }) => time.getTime() === chosen?.getTime()
  );
  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setCustom(false);
        }
      }}
      open={open}
    >
      <PopoverTrigger
        aria-label={`When: ${whenLabel(value)}`}
        className={rowTriggerStyle}
        type="button"
      >
        <span className="text-muted-foreground">When</span>
        <span className="ml-auto truncate font-medium">{whenLabel(value)}</span>
        <Icon
          className="text-muted-foreground"
          icon={ArrowDown01Icon}
          size={14}
        />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="When to post"
        className={cn("z-[70] p-1", custom ? "w-auto p-0" : "w-72")}
        collisionPadding={8}
      >
        {custom ? (
          <CustomTime
            initial={chosen ?? times[0]!.time}
            onDone={(time) => pick({ mode: "schedule", time })}
          />
        ) : (
          <>
            <Option
              onClick={() => pick({ mode: "publish_now" })}
              selected={value.mode === "publish_now"}
            >
              Now
            </Option>
            {times.map(({ label, time }) => (
              <Option
                detail={
                  isSameDay(time, new Date())
                    ? clockTime(time.getTime())
                    : format(time, "EEE h:mm a")
                }
                key={label}
                onClick={() => pick({ mode: "schedule", time })}
                selected={time.getTime() === chosen?.getTime()}
              >
                {label}
              </Option>
            ))}
            <Option
              detail={
                chosen && !isSuggested ? scheduleLabel(chosen) : undefined
              }
              onClick={() => setCustom(true)}
              selected={chosen !== null && !isSuggested}
            >
              Pick a date and time
            </Option>
            <div className="-mx-1 my-1 border-t" />
            <Option
              onClick={() => pick({ mode: "draft" })}
              selected={value.mode === "draft"}
            >
              Save as draft
            </Option>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
};
