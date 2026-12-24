import { Button } from "@delulu/design-system/components/ui/button";
import type { ReactNode } from "react";
import { errorMessage } from "../lib/api.ts";

export const EmptyState = ({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) => (
  <div className="mx-auto flex max-w-sm flex-col items-center gap-2 px-6 py-20 text-center">
    <h2 className="font-medium">{title}</h2>
    {children && (
      <div className="text-pretty text-muted-foreground text-sm">
        {children}
      </div>
    )}
    {action && <div className="mt-3">{action}</div>}
  </div>
);

export const LoadError = ({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) => (
  <EmptyState
    action={
      <Button onClick={retry} variant="outline">
        Try again
      </Button>
    }
    title="This did not load"
  >
    {errorMessage(error)}
  </EmptyState>
);
