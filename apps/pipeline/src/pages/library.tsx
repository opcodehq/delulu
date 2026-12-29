import { Button } from "@delulu/design-system/components/ui/button";
import { Skeleton } from "@delulu/design-system/components/ui/skeleton";
import { cn } from "@delulu/design-system/lib/utils";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  type ContentSummary,
  formatLabels,
  stageLabels,
} from "../../shared/content.ts";
import { FilterBar } from "../components/filter-bar.tsx";
import { PlatformIcons, StageMark } from "../components/marks.tsx";
import { Frame, PageHeader, Rails } from "../components/page.tsx";
import { PeekLayout } from "../components/peek-layout.tsx";
import { EmptyState, LoadError } from "../components/states.tsx";
import { libraryQuery } from "../lib/queries.ts";
import { useActorName } from "../lib/session.tsx";
import { clockTime, groupByDay } from "../lib/time.ts";
import { useFilters, usePeek } from "../lib/use-filters.ts";

const Row = ({
  item,
  isOpen,
  compact,
  onOpen,
}: {
  item: ContentSummary;
  isOpen: boolean;
  compact: boolean;
  onOpen: () => void;
}) => {
  const actorName = useActorName();
  return (
    <li>
      <button
        className={cn(
          "flex min-h-9 w-full items-center gap-3 px-3 py-1.5 text-left text-[0.8125rem] outline-none hover:bg-muted focus-visible:bg-accent focus-visible:shadow-[inset_0_0_0_2px_var(--ring)] max-md:min-h-14",
          isOpen && "bg-primary/10 hover:bg-primary/10"
        )}
        onClick={onOpen}
        type="button"
      >
        <span title={stageLabels[item.stage]}>
          <StageMark stage={item.stage} />
          <span className="sr-only">{stageLabels[item.stage]}</span>
        </span>
        <span className="flex min-w-0 flex-1 gap-x-3 max-md:flex-col">
          <span className="max-w-full shrink-0 truncate font-medium">
            {item.title}
          </span>
          {item.positioning && (
            <span
              className={cn(
                "truncate text-muted-foreground max-md:text-[0.8125rem]",
                compact && "hidden"
              )}
            >
              {item.positioning}
            </span>
          )}
        </span>
        <span className="text-muted-foreground">
          <PlatformIcons platforms={item.platforms} />
        </span>
        <span
          className={cn(
            "w-20 text-muted-foreground max-md:hidden",
            compact && "hidden"
          )}
        >
          {formatLabels[item.format]}
        </span>
        <span
          className={cn(
            "w-24 truncate text-muted-foreground max-md:hidden",
            compact && "hidden"
          )}
        >
          {actorName(item.createdBy)}
        </span>
        <span className="w-16 text-right text-muted-foreground text-xs tabular-nums">
          {clockTime(item.createdAt)}
        </span>
      </button>
    </li>
  );
};

export const LibraryPage = () => {
  const { filters, setFilter } = useFilters();
  const { peek, setPeek } = usePeek();
  const query = useInfiniteQuery(libraryQuery(filters));
  const items = query.data?.pages.flatMap((page) => page.data) ?? [];
  const groups = groupByDay(items, (item) => item.createdAt);
  const archived = filters.archived === "true";

  return (
    <PeekLayout>
      <PageHeader title={archived ? "Archive" : "All content"}>
        <FilterBar filters={filters} setFilter={setFilter} withStage>
          <Button
            className="px-2 font-normal text-[0.8125rem] text-muted-foreground"
            onClick={() => setFilter("archived", archived ? undefined : "true")}
            variant="ghost"
          >
            {archived ? "Leave archive" : "Archive"}
          </Button>
        </FilterBar>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Rails className="max-w-6xl">
          {query.isPending && (
            <div className="space-y-3 px-3 pt-8">
              {[0, 1, 2, 3, 4].map((row) => (
                <Skeleton className="h-9" key={row} />
              ))}
            </div>
          )}
          {query.isError && !query.data && (
            <LoadError error={query.error} retry={() => query.refetch()} />
          )}
          {query.data && !items.length && (
            <EmptyState
              title={archived ? "The archive is empty" : "Nothing here yet"}
            >
              {archived
                ? "Archived content waits here until you restore it."
                : "Everything you make is listed here by day."}
            </EmptyState>
          )}
          {groups.map((group, index) => (
            <Frame
              header={
                <>
                  <h2 className="font-medium">{group.label}</h2>
                  {/* The last day may continue on the next page. */}
                  {(index < groups.length - 1 || !query.hasNextPage) && (
                    <span className="text-muted-foreground tabular-nums">
                      {group.items.length}
                    </span>
                  )}
                </>
              }
              key={group.label}
            >
              <ul className="divide-y overflow-hidden rounded-[inherit]">
                {group.items.map((item) => (
                  <Row
                    compact={peek !== null}
                    isOpen={peek === item.id}
                    item={item}
                    key={item.id}
                    onOpen={() => setPeek(item.id)}
                  />
                ))}
              </ul>
            </Frame>
          ))}
          {query.hasNextPage && (
            <Button
              className="mx-auto flex"
              disabled={query.isFetchingNextPage}
              onClick={() => query.fetchNextPage()}
              variant="outline"
            >
              Show older
            </Button>
          )}
        </Rails>
      </div>
    </PeekLayout>
  );
};
