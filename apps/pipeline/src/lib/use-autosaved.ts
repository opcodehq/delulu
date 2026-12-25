import { useEffect, useMemo, useSyncExternalStore } from "react";
import { Autosaver } from "./autosave.ts";

type AnySaver = Pick<
  Autosaver<{ version: number }>,
  "flush" | "isDirty" | "isIdle"
>;
// Savers outlive their editor, so closing a page never cuts off a save.
const savers = new Map<string, AnySaver>();

/** Forgets unsaved text, for when the next person may be someone else. */
export const abandonDrafts = () => savers.clear();

const flushAll = () => {
  for (const saver of savers.values()) {
    saver.flush();
  }
};
window.addEventListener("online", flushAll);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    flushAll();
  }
});
window.addEventListener("beforeunload", (event) => {
  if ([...savers.values()].some((saver) => saver.isDirty)) {
    flushAll();
    event.preventDefault();
  }
});

/** Shares one saver per record, fed by whatever the server last returned. */
export const useAutosaved = <
  T extends { readonly id: string; readonly version: number },
  Patch extends object,
>(
  kind: string,
  record: T,
  options: {
    save: (patch: Patch & { expectedVersion: number }) => Promise<T>;
    load: () => Promise<T>;
    onSaved: (value: T) => void;
  }
) => {
  const key = `${kind}:${record.id}`;
  const saver = useMemo(() => {
    const existing = savers.get(key) as Autosaver<T, Patch> | undefined;
    if (existing) {
      return existing;
    }
    const created = new Autosaver<T, Patch>({ initial: record, ...options });
    savers.set(key, created);
    return created;
  }, [key]);

  useEffect(() => saver.receive(record), [saver, record]);
  useEffect(
    () => () => {
      saver.flush().finally(() => {
        if (saver.isIdle) {
          savers.delete(key);
        }
      });
    },
    [saver, key]
  );
  return { saver, ...useSyncExternalStore(saver.subscribe, saver.getSnapshot) };
};
