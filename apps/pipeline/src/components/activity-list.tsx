import { Button } from "@delulu/design-system/components/ui/button";
import { Skeleton } from "@delulu/design-system/components/ui/skeleton";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "wouter";
import type { Activity } from "../../shared/content.ts";
import { activityQuery } from "../lib/queries.ts";
import { useActorName } from "../lib/session.tsx";
import { clockTime, groupByDay } from "../lib/time.ts";
import { Frame } from "./page.tsx";
import { EmptyState, LoadError } from "./states.tsx";

const verbs: Record<Activity["action"], string> = {
  created: "created",
  edited: "edited",
  moved: "moved",
  archived: "archived",
  restored: "restored",
  sent: "sent to Delulu",
};

const Day = ({
  label,
  framed,
  children,
}: {
  label: string;
  framed: boolean;
  children: ReactNode;
}) =>
  framed ? (
    <Frame header={<h2 className="font-medium">{label}</h2>}>{children}</Frame>
  ) : (
    <section>
      <h2 className="px-3 pt-2 pb-1 text-muted-foreground text-xs">{label}</h2>
      {children}
    </section>
  );

export const ActivityList = ({ subjectId }: { subjectId?: string }) => {
  const actorName = useActorName();
  const query = useInfiniteQuery(activityQuery(subjectId));
  if (query.isPending) {
    return (
      <div className="space-y-4 p-3">
        {[0, 1, 2, 3].map((row) => (
          <Skeleton className="h-5 w-full" key={row} />
        ))}
      </div>
    );
  }
  if (query.isError && !query.data) {
    return <LoadError error={query.error} retry={() => query.refetch()} />;
  }
  const items = query.data.pages.flatMap((page) => page.data);
  if (!items.length) {
    return (
      <EmptyState title="Nothing has happened yet">
        Everything you and your agents add, edit or move shows up here.
      </EmptyState>
    );
  }
  return (
    <div className={subjectId ? "min-h-[45vh] py-1" : "space-y-4"}>
      {groupByDay(items, (item) => item.at).map((group) => (
        <Day framed={!subjectId} key={group.label} label={group.label}>
          <ul className="divide-y">
            {group.items.map((item) => (
              <li
                className="flex items-baseline gap-3 px-3 py-1.5 text-[0.8125rem]"
                key={item.id}
              >
                <p className="min-w-0 flex-1 text-muted-foreground">
                  <span className="font-medium text-foreground">
                    {actorName(item.actor)}
                  </span>{" "}
                  {verbs[item.action]}{" "}
                  {!subjectId && (
                    <Link
                      className="font-medium text-foreground underline-offset-4 hover:underline"
                      href={
                        item.subjectType === "doc"
                          ? `/docs/${item.subjectId}`
                          : `/content/${item.subjectId}`
                      }
                    >
                      {item.subjectTitle}
                    </Link>
                  )}{" "}
                  {item.detail}
                </p>
                <time
                  className="shrink-0 text-muted-foreground text-xs tabular-nums"
                  dateTime={new Date(item.at).toISOString()}
                >
                  {clockTime(item.at)}
                </time>
              </li>
            ))}
          </ul>
        </Day>
      ))}
      {query.hasNextPage && (
        <Button
          className={subjectId ? "m-3" : "mx-auto flex"}
          disabled={query.isFetchingNextPage}
          onClick={() => query.fetchNextPage()}
          variant="outline"
        >
          Show older
        </Button>
      )}
    </div>
  );
};
