import {
  differenceInDays,
  format,
  formatDistanceToNowStrict,
  isThisYear,
  isToday,
  isYesterday,
} from "date-fns";

const UNIT = / (minute|hour|day)s?$/;

export const shortAge = (at: number) => {
  if (Date.now() - at < 60_000) {
    return "now";
  }
  if (differenceInDays(Date.now(), at) >= 7) {
    return format(at, isThisYear(at) ? "MMM d" : "MMM d, yyyy");
  }
  return formatDistanceToNowStrict(at).replace(
    UNIT,
    (_match, unit: string) => unit[0]!
  );
};

export const dayLabel = (at: number) => {
  if (isToday(at)) {
    return "Today";
  }
  if (isYesterday(at)) {
    return "Yesterday";
  }
  return format(at, isThisYear(at) ? "EEEE, MMM d" : "MMM d, yyyy");
};

export const fullTime = (at: number) => format(at, "MMM d, yyyy 'at' h:mm a");
export const clockTime = (at: number) => format(at, "h:mm a");

/** Groups a sorted list into runs that share a calendar day. */
export const groupByDay = <T>(items: readonly T[], at: (item: T) => number) => {
  const groups: { label: string; items: T[] }[] = [];
  for (const item of items) {
    const label = dayLabel(at(item));
    const last = groups.at(-1);
    if (last?.label === label) {
      last.items.push(item);
    } else {
      groups.push({ label, items: [item] });
    }
  }
  return groups;
};

const WORDS_PER_MINUTE = 150;
export const scriptLength = (script: string) => {
  const words = script.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
  const seconds = Math.round((words / WORDS_PER_MINUTE) * 60);
  return {
    words,
    spoken: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
  };
};
