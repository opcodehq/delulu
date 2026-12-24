import { type ReactNode, useEffect } from "react";
import { usePeek } from "../lib/use-filters.ts";
import { ContentDetail } from "./content-detail.tsx";

/** Keeps the list in view and usable while one piece is open beside it. */
export const PeekLayout = ({ children }: { children: ReactNode }) => {
  const { peek, setPeek } = usePeek();
  useEffect(() => {
    if (!peek) {
      return;
    }
    const close = (event: KeyboardEvent) => {
      // Open menus and dialogs handle Escape first.
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector(
          "[role=dialog], [role=menu], [role=listbox], [data-radix-popper-content-wrapper]"
        )
      ) {
        setPeek(null);
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [peek]);

  return (
    <div className="flex h-full">
      <div className="flex h-full min-w-0 flex-1 flex-col">{children}</div>
      {peek && (
        <aside
          aria-label="Content"
          className="fade-in slide-in-from-right-4 h-full animate-in border-l bg-background duration-200 max-lg:fixed max-lg:inset-0 max-lg:z-40 max-lg:border-0 lg:w-[min(42rem,56%)] lg:shrink-0"
        >
          <ContentDetail id={peek} key={peek} onClose={() => setPeek(null)} />
        </aside>
      )}
    </div>
  );
};
