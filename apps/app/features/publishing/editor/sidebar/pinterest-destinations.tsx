"use client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useState } from "react";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspace } from "@/shell/providers/workspace";
import { useResourceAtom } from "@/shell/state/resources";

interface DestinationProps {
  providerId: string;
  boardId?: string;
  selected?: string;
  onChoose: (id: string) => void;
}

export function PinterestDestinations(props: DestinationProps) {
  const { workspaceId } = useWorkspace();
  if (!workspaceId) {
    return null;
  }
  return (
    <DestinationPage
      {...props}
      key={JSON.stringify([workspaceId, props.providerId, props.boardId])}
      workspaceId={workspaceId}
    />
  );
}

function DestinationPage({
  workspaceId,
  providerId,
  boardId,
  selected,
  onChoose,
}: DestinationProps & { workspaceId: string }) {
  const { resources } = useApiClient();
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const noun = boardId ? "sections" : "boards";
  const result = useResourceAtom({
    ...resources.connections.pinterestDestinations(workspaceId, providerId, {
      boardId,
      bookmark: history.at(-1),
    }),
    enabled: open,
    retry: 0,
    suspense: false,
    throwOnError: false,
  });
  const page = result.isError ? undefined : result.data;
  const next = page?.bookmark;
  return (
    <div className="space-y-2">
      <Button
        aria-expanded={open}
        className="min-h-11"
        onClick={() => setOpen(!open)}
        type="button"
        variant="outline"
      >
        {open ? "Hide" : "Browse"} {noun}
      </Button>
      {open && (
        <div className="space-y-2">
          {result.isPending && <output>Loading {noun}…</output>}
          {result.isError && (
            <>
              <p role="alert">
                Couldn’t load {noun}. Check this Pinterest connection.
              </p>
              <Button
                className="min-h-11"
                onClick={() => result.refetch()}
                type="button"
                variant="outline"
              >
                Retry {noun}
              </Button>
            </>
          )}
          {page && (
            <div className="max-h-52 overflow-y-auto rounded-md border">
              {page.items.length === 0 && (
                <p className="p-3 text-sm">No {noun} on this page.</p>
              )}
              {page.items.map(({ id, name }) => (
                <Button
                  aria-pressed={selected === id}
                  className="h-auto min-h-11 w-full flex-col items-start gap-1 whitespace-normal text-left"
                  key={id}
                  onClick={() => onChoose(id)}
                  type="button"
                  variant={selected === id ? "secondary" : "ghost"}
                >
                  <span className="max-w-full [overflow-wrap:anywhere]">
                    {name}
                  </span>
                  <span className="max-w-full break-all text-muted-foreground">
                    {id}
                  </span>
                </Button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {history.length > 0 && (
              <Button
                className="min-h-11"
                onClick={() => setHistory(history.slice(0, -1))}
                type="button"
                variant="outline"
              >
                Previous {noun}
              </Button>
            )}
            {next &&
              (history.includes(next) ? (
                <p role="alert">Pinterest returned a repeated page.</p>
              ) : (
                <Button
                  className="min-h-11"
                  onClick={() => setHistory([...history, next])}
                  type="button"
                  variant="outline"
                >
                  Next {noun}
                </Button>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
