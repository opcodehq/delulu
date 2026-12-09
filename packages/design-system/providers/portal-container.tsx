"use client";

import { createContext, type ReactNode, useContext, useState } from "react";

const PortalContainerContext = createContext<HTMLElement | undefined>(
  undefined
);

/** Keep overlays inside the presentation scope without mutating document styles. */
export function PortalContainerProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  return (
    <PortalContainerContext.Provider value={container ?? undefined}>
      <div className="contents" ref={setContainer}>
        {children}
      </div>
    </PortalContainerContext.Provider>
  );
}

export const usePortalContainer = () => useContext(PortalContainerContext);
