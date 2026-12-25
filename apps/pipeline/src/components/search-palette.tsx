import { Button } from "@delulu/design-system/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@delulu/design-system/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@delulu/design-system/components/ui/dialog";
import { Icon } from "@delulu/design-system/providers/icon";
import { File02Icon } from "@delulu/icons";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import type { ContentPage, DocSummary } from "../../shared/content.ts";
import { api, errorMessage } from "../lib/api.ts";
import { shortAge } from "../lib/time.ts";
import { useReturnFocus } from "../lib/use-return-focus.ts";
import { StageMark } from "./marks.tsx";
import { Panel } from "./page.tsx";

export const SearchPalette = ({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const [, navigate] = useLocation();
  const returnFocus = useReturnFocus(open);
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 150);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => {
    if (!open) {
      setText("");
      setSearch("");
    }
  }, [open]);

  const results = useQuery({
    queryKey: ["search", search],
    queryFn: async () => {
      const query = search ? `search=${encodeURIComponent(search)}` : "";
      const [content, docs] = await Promise.all([
        api.get<ContentPage>(`/content?limit=12&${query}`),
        api.get<DocSummary[]>(`/docs?${query}`),
      ]);
      return { content: content.data, docs };
    },
    enabled: open,
    placeholderData: (previous) => previous,
  });
  const go = (path: string) => {
    onOpenChange(false);
    navigate(path);
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="top-[12vh] translate-y-0 sm:max-w-xl [&>button]:hidden"
        onCloseAutoFocus={returnFocus}
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        <DialogDescription className="sr-only">
          Search titles, scripts, post text and docs
        </DialogDescription>
        <Panel className="overflow-hidden">
          <Command className="bg-transparent" shouldFilter={false}>
            <CommandInput
              onValueChange={setText}
              placeholder="Search titles, scripts and docs"
              value={text}
            />
            <CommandList className="max-h-[60vh]">
              {results.isError ? (
                <div
                  className="flex flex-col items-center gap-2 py-6 text-sm"
                  role="alert"
                >
                  Search did not work: {errorMessage(results.error)}
                  <Button
                    onClick={() => results.refetch()}
                    // The list around it takes Enter for its selected row.
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.stopPropagation();
                      }
                    }}
                    variant="outline"
                  >
                    Try again
                  </Button>
                </div>
              ) : (
                results.data && <CommandEmpty>Nothing matches</CommandEmpty>
              )}
              {Boolean(results.data?.content.length) && (
                <CommandGroup heading={search ? "Content" : "Recent"}>
                  {results.data?.content.map((item) => (
                    <CommandItem
                      key={item.id}
                      onSelect={() => go(`/content/${item.id}`)}
                      value={item.id}
                    >
                      <StageMark stage={item.stage} />
                      <span className="flex-1 truncate">{item.title}</span>
                      <span className="text-muted-foreground text-xs">
                        {shortAge(item.createdAt)}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {Boolean(results.data?.docs.length) && (
                <CommandGroup heading="Docs">
                  {results.data?.docs.map((doc) => (
                    <CommandItem
                      key={doc.id}
                      onSelect={() => go(`/docs/${doc.id}`)}
                      value={doc.id}
                    >
                      <Icon icon={File02Icon} size={15} />
                      <span className="truncate">{doc.title}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
            </CommandList>
          </Command>
        </Panel>
      </DialogContent>
    </Dialog>
  );
};
