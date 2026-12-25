import { useSyncExternalStore } from "react";
import { useSearchParams } from "wouter";
import type { Filters } from "./queries.ts";

const names = [
  "search",
  "platform",
  "format",
  "tag",
  "stage",
  "archived",
] as const;

/** Filters live in the URL, so a view can be bookmarked and Back works. */
export const useFilters = () => {
  const [params, setParams] = useSearchParams();
  const filters: Filters = Object.fromEntries(
    names.flatMap((name) => {
      const value = params.get(name);
      return value ? [[name, value]] : [];
    })
  );
  const setFilter = (name: keyof Filters, value: string | undefined) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) {
          next.set(name, value);
        } else {
          next.delete(name);
        }
        return next;
      },
      { replace: true }
    );
  return { filters, setFilter };
};

/** The content open beside the current list. */
export const usePeek = () => {
  const [params, setParams] = useSearchParams();
  const setPeek = (id: string | null) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (id) {
        next.set("open", id);
      } else {
        next.delete("open");
      }
      return next;
    });
  return { peek: params.get("open") || null, setPeek };
};

// Tailwind's `lg`, below which the open piece covers the page.
const narrow = window.matchMedia("(width < 64rem)");
const watchWidth = (listener: () => void) => {
  narrow.addEventListener("change", listener);
  return () => narrow.removeEventListener("change", listener);
};

/** Whether an open piece hides the rest of the page, which then goes inert. */
export const useCovered = (isOpen: boolean) =>
  useSyncExternalStore(watchWidth, () => narrow.matches) && isOpen;
