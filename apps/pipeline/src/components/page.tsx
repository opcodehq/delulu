import { cn } from "@delulu/design-system/lib/utils";
import type { ReactNode } from "react";

/** The raised surface inside a frame. */
export const Panel = ({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) => (
  <div className={cn("rounded-[0.5625rem] bg-card shadow-card", className)}>
    {children}
  </div>
);

/** A tinted tray around a raised panel, with room for details either side. */
export const Frame = ({
  header,
  footer,
  children,
  className,
}: {
  header?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}) => (
  <section className={cn("frame rounded-xl bg-tray p-[0.1875rem]", className)}>
    {header && (
      <div className="flex min-h-8 items-center gap-2 px-3 py-0.5 text-[0.8125rem]">
        {header}
      </div>
    )}
    <Panel>{children}</Panel>
    {footer && (
      <div className="px-3 pt-1.5 pb-1 text-muted-foreground text-xs">
        {footer}
      </div>
    )}
  </section>
);

/** The column that carries the guides. Frames inside it sit on the lines. */
export const Rails = ({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) => (
  <div className="flex min-h-full overflow-x-clip px-3 md:px-6">
    <div
      className={cn(
        "rails mx-auto w-full max-w-2xl space-y-4 pt-4 pb-16",
        className
      )}
    >
      {children}
    </div>
  </div>
);

export const PageHeader = ({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: ReactNode;
  children?: ReactNode;
}) => (
  <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-4 py-[0.3125rem]">
    <h1 className="font-semibold text-sm">{title}</h1>
    {detail && (
      <span className="text-[0.8125rem] text-muted-foreground tabular-nums">
        {detail}
      </span>
    )}
    <span className="flex-1" />
    {children}
  </header>
);

/** A page read top to bottom. */
export const ReadingPage = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => (
  <div className="flex h-full flex-col">
    <PageHeader title={title} />
    <div className="min-h-0 flex-1 overflow-y-auto">
      <Rails>{children}</Rails>
    </div>
  </div>
);
