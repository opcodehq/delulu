import {
  addDays,
  format,
  isThisYear,
  isToday,
  isTomorrow,
  nextMonday,
  set,
} from "date-fns";

const at = (day: Date, hours: number, minutes = 0) =>
  set(day, { hours, minutes, seconds: 0, milliseconds: 0 });

/** Times worth one click. Every one is still ahead of `now`. */
export const suggestedTimes = (now: Date) => {
  const tonight = at(now, 18);
  const tomorrow = at(addDays(now, 1), 9);
  const monday = at(nextMonday(now), 9);
  return [
    ...(tonight > now ? [{ label: "This evening", time: tonight }] : []),
    { label: "Tomorrow morning", time: tomorrow },
    ...(monday > tomorrow ? [{ label: "Next Monday", time: monday }] : []),
  ];
};

/** The day from a calendar with the time from a time field, "HH:mm". */
export const combine = (day: Date, time: string) => {
  const [hours = Number.NaN, minutes = Number.NaN] = time
    .split(":")
    .map(Number);
  return at(day, hours, minutes);
};

export const scheduleLabel = (time: Date) => {
  const day = isToday(time)
    ? "Today"
    : isTomorrow(time)
      ? "Tomorrow"
      : format(time, isThisYear(time) ? "EEE, MMM d" : "MMM d, yyyy");
  return `${day} at ${format(time, "h:mm a")}`;
};
