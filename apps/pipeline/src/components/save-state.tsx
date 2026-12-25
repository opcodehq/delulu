import { Button } from "@delulu/design-system/components/ui/button";
import { useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "../lib/api.ts";
import type { SaveStatus } from "../lib/autosave.ts";

const labels: Record<Exclude<SaveStatus, "conflict">, string> = {
  saved: "Saved",
  saving: "Saving",
  offline: "Not saved yet. Retrying",
  error: "Not saved",
};

export const SaveState = ({
  status,
  error,
}: {
  status: SaveStatus;
  error: string | null;
}) => (
  <output
    className={
      status === "saved" || status === "saving"
        ? "text-muted-foreground text-xs"
        : "text-destructive text-xs dark:text-red-400"
    }
    title={error ?? undefined}
  >
    {status === "conflict" ? "Not saved" : labels[status]}
    {status === "error" && error ? `: ${error}` : ""}
  </output>
);

export const ConflictBanner = ({
  saver,
}: {
  saver: { resolve(choice: "mine" | "theirs"): Promise<void> };
}) => {
  const [resolving, setResolving] = useState(false);
  const resolve = (choice: "mine" | "theirs") => {
    setResolving(true);
    saver
      .resolve(choice)
      .catch((error) => toast.error(errorMessage(error)))
      .finally(() => setResolving(false));
  };
  return (
    <div
      className="frame flex flex-wrap items-center gap-2 rounded-xl bg-tray px-4 py-3 text-sm"
      role="alert"
    >
      <p className="min-w-56 flex-1">
        This was changed somewhere else while you were writing. Your text is
        still here but is not saved.
      </p>
      <Button
        disabled={resolving}
        onClick={() => resolve("theirs")}
        variant="outline"
      >
        Use the other version
      </Button>
      <Button disabled={resolving} onClick={() => resolve("mine")}>
        Keep mine
      </Button>
    </div>
  );
};
