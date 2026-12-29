import { Button } from "@delulu/design-system/components/ui/button";
import { ScrollArea } from "@delulu/design-system/components/ui/scroll-area";
import { Skeleton } from "@delulu/design-system/components/ui/skeleton";
import { cn } from "@delulu/design-system/lib/utils";
import { Icon } from "@delulu/design-system/providers/icon";
import { Add01Icon } from "@delulu/icons";
import {
  type Active,
  type Announcements,
  closestCorners,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  KeyboardSensor,
  MouseSensor,
  type Over,
  pointerWithin,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Link } from "wouter";
import {
  type Content,
  type ContentCreate,
  type ContentSummary,
  formatLabels,
  type Stage,
  stageLabels,
  stages,
} from "../../shared/content.ts";
import { FilterBar } from "../components/filter-bar.tsx";
import { PlatformIcons, StageMark, stagePill } from "../components/marks.tsx";
import { PageHeader } from "../components/page.tsx";
import { PeekLayout } from "../components/peek-layout.tsx";
import { EmptyState, LoadError } from "../components/states.tsx";
import { api, errorMessage } from "../lib/api.ts";
import {
  boardQuery,
  contentSaved,
  type Filters,
  toQuery,
  useMoveCard,
} from "../lib/queries.ts";
import { useActorName } from "../lib/session.tsx";
import { fullTime, shortAge } from "../lib/time.ts";
import { useFilters, usePeek } from "../lib/use-filters.ts";

/** Left and Right move a picked-up card one whole column at a time. */
const nextColumn: KeyboardCoordinateGetter = (
  event,
  { context: { active, over, droppableRects }, currentCoordinates }
) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.code];
  if (!step) {
    return;
  }
  event.preventDefault();
  const card = active?.data.current?.card as ContentSummary | undefined;
  const from = stages.indexOf((over?.id as Stage) ?? card?.stage);
  const target = stages[from + step];
  const rect = target && droppableRects.get(target);
  return rect ? { x: rect.left, y: currentCoordinates.y } : currentCoordinates;
};

const titleOf = (active: Active) =>
  (active.data.current?.card as ContentSummary | undefined)?.title ?? "Card";
const stageOf = (over: Over | null) =>
  over ? stageLabels[over.id as Stage] : "no stage";
const announcements: Announcements = {
  onDragStart: ({ active }) => `Picked up ${titleOf(active)}`,
  onDragOver: ({ active, over }) =>
    `${titleOf(active)} is over ${stageOf(over)}`,
  onDragEnd: ({ active, over }) =>
    `${titleOf(active)} dropped in ${stageOf(over)}`,
  onDragCancel: ({ active }) => `${titleOf(active)} was not moved`,
};
const instructions = {
  draggable:
    "Press Enter to open. Press Space to pick up, Left and Right to change stage, Space to drop, Escape to cancel.",
};

const CardFace = ({ card }: { card: ContentSummary }) => {
  const actorName = useActorName();
  return (
    <>
      <span className="block w-full rounded-[0.5625rem] bg-card px-2.5 py-2 shadow-card">
        <span className="line-clamp-3 text-pretty font-medium text-[0.8125rem] leading-[1.4]">
          {card.title}
        </span>
        {card.positioning && (
          <span className="mt-0.5 line-clamp-2 text-muted-foreground text-xs leading-normal">
            {card.positioning}
          </span>
        )}
      </span>
      <span className="flex w-full items-center gap-2 px-2 pt-1 pb-0.5 text-muted-foreground text-xs">
        {card.platforms.length > 0 && (
          <PlatformIcons platforms={card.platforms} />
        )}
        <span>{formatLabels[card.format]}</span>
        <span
          className="ml-auto truncate tabular-nums"
          title={`Added ${fullTime(card.createdAt)} by ${actorName(card.createdBy)}`}
        >
          {shortAge(card.createdAt)}
        </span>
      </span>
    </>
  );
};

const cardStyle =
  "flex w-full flex-col rounded-xl bg-tray p-[0.1875rem] text-left outline-none";

const Card = ({
  card,
  isOpen,
  onOpen,
}: {
  card: ContentSummary;
  isOpen: boolean;
  onOpen: () => void;
}) => {
  const { setNodeRef, listeners, attributes, isDragging } = useDraggable({
    id: card.id,
    data: { card },
  });
  const element = useRef<HTMLButtonElement | null>(null);
  // Opening the panel narrows the board, which can push this card out of view.
  useEffect(() => {
    if (isOpen) {
      element.current?.scrollIntoView({ block: "nearest", inline: "center" });
    }
  }, [isOpen]);
  return (
    <button
      {...attributes}
      {...listeners}
      aria-roledescription="Movable card"
      className={cn(
        cardStyle,
        "touch-manipulation ring-primary/35 ring-inset transition-[box-shadow] duration-100 hover:ring-2 focus-visible:ring-2 focus-visible:ring-ring",
        isOpen && "ring-2 ring-primary hover:ring-primary",
        isDragging && "opacity-35"
      )}
      onClick={onOpen}
      ref={(node) => {
        element.current = node;
        setNodeRef(node);
      }}
      type="button"
    >
      <CardFace card={card} />
    </button>
  );
};

/** A title that did not save stays on screen until it is added or dismissed. */
const addIdea = async (input: ContentCreate) => {
  try {
    contentSaved(await api.post<Content>("/content", input));
  } catch (error) {
    toast.error(`"${input.title}" was not added`, {
      description: errorMessage(error),
      duration: Number.POSITIVE_INFINITY,
      // The same key, so a lost reply does not add it twice.
      action: { label: "Try again", onClick: () => addIdea(input) },
    });
  }
};

const QuickAdd = ({
  stage,
  onClose,
}: {
  stage: Stage;
  onClose: () => void;
}) => {
  const [title, setTitle] = useState("");
  const add = () => {
    const value = title.trim();
    if (!value) {
      return;
    }
    // Clear first so a burst of ideas is not slowed by the network.
    setTitle("");
    addIdea({
      title: value,
      stage,
      externalKey: `quick:${crypto.randomUUID()}`,
    });
  };
  return (
    <textarea
      aria-label={`New title in ${stageLabels[stage]}`}
      autoFocus
      className={cn(
        cardStyle,
        "auto-grow bg-card px-3 py-2.5 font-medium text-[0.8125rem] leading-[1.45] ring-2 ring-primary ring-inset max-md:text-base"
      )}
      maxLength={300}
      onBlur={() => {
        add();
        onClose();
      }}
      onChange={(event) => setTitle(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          add();
        } else if (event.key === "Escape") {
          event.preventDefault();
          setTitle("");
          onClose();
        }
      }}
      placeholder="Title, then Enter"
      rows={1}
      value={title}
    />
  );
};

const Column = ({
  stage,
  total,
  cards,
  openId,
  filters,
  onOpen,
}: {
  stage: Stage;
  total: number;
  cards: readonly ContentSummary[];
  openId: string | null;
  filters: Filters;
  onOpen: (id: string) => void;
}) => {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  const [adding, setAdding] = useState(false);
  return (
    <section
      aria-label={`${stageLabels[stage]}, ${total}`}
      className={cn(
        "group/column flex h-full w-[82vw] shrink-0 snap-start flex-col transition-colors md:w-auto md:min-w-52 md:max-w-88 md:flex-1",
        isOver && "bg-primary/8"
      )}
      ref={setNodeRef}
    >
      <header className="guide-below flex h-10 shrink-0 items-center gap-2 px-2.5">
        <h2
          className="flex h-6 items-center gap-1.5 rounded-md px-2 font-medium text-xs"
          style={stagePill(stage)}
        >
          <StageMark stage={stage} />
          {stageLabels[stage]}
        </h2>
        <span className="text-muted-foreground text-xs tabular-nums">
          {total}
        </span>
        <Button
          aria-label={`Add to ${stageLabels[stage]}`}
          className="ml-auto text-muted-foreground focus-visible:opacity-100 group-hover/column:opacity-100 [@media(hover:hover)]:opacity-0"
          onClick={() => setAdding(true)}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={Add01Icon} size={15} />
        </Button>
      </header>
      {/* Its scrollbar floats, so cards keep their place beside the guide. */}
      <ScrollArea
        className="min-h-0 flex-1"
        maskHeight={0}
        // The viewport's own wrapper is a table, which long words would widen.
        viewportClassName="[&>div]:block!"
      >
        <div className="guide-stack pb-8">
          {adding && (
            <div>
              <QuickAdd onClose={() => setAdding(false)} stage={stage} />
            </div>
          )}
          {cards.map((card) => (
            <div key={card.id}>
              <Card
                card={card}
                isOpen={card.id === openId}
                onOpen={() => onOpen(card.id)}
              />
            </div>
          ))}
          {total > cards.length && (
            <div>
              <Button
                asChild
                className="flex focus-visible:ring-inset"
                variant="ghost"
              >
                <Link href={`/content?${toQuery({ ...filters, stage })}`}>
                  See all {total}
                </Link>
              </Button>
            </div>
          )}
        </div>
      </ScrollArea>
    </section>
  );
};

export const BoardPage = () => {
  const { filters, setFilter } = useFilters();
  const { peek, setPeek } = usePeek();
  // Columns already are stages, so that filter only applies to the list.
  const boardFilters = { ...filters, stage: undefined, archived: undefined };
  const board = useQuery(boardQuery(boardFilters));
  const move = useMoveCard();
  const [dragged, setDragged] = useState<ContentSummary | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 220, tolerance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: nextColumn,
      // A smooth scroll still running at the next key press loses the move.
      scrollBehavior: "auto",
      // Enter opens the card, so only Space picks it up.
      keyboardCodes: {
        start: ["Space"],
        cancel: ["Escape"],
        end: ["Space", "Enter"],
      },
    })
  );
  const cardOf = (event: DragStartEvent | DragEndEvent) =>
    event.active.data.current?.card as ContentSummary;

  const { data } = board;
  const total = data
    ? stages.reduce((sum, stage) => sum + data.columns[stage].total, 0)
    : 0;
  const filtered = Boolean(
    filters.search || filters.platform || filters.format || filters.tag
  );

  const body = () => {
    if (!data) {
      return board.isError ? (
        <LoadError error={board.error} retry={() => board.refetch()} />
      ) : (
        <div className="flex gap-3 px-4">
          {stages.map((stage) => (
            <div
              className="w-[82vw] shrink-0 space-y-2 pt-11 md:w-auto md:min-w-56 md:flex-1"
              key={stage}
            >
              <Skeleton className="h-20 rounded-lg" />
              <Skeleton className="h-20 rounded-lg" />
            </div>
          ))}
        </div>
      );
    }
    if (total === 0 && filtered) {
      return (
        <EmptyState title="Nothing matches these filters">
          Try another word, platform or format.
        </EmptyState>
      );
    }
    return (
      <DndContext
        accessibility={{
          announcements,
          screenReaderInstructions: instructions,
        }}
        // Follow the pointer; keyboard moves have none, so use distance.
        collisionDetection={(args) =>
          args.pointerCoordinates ? pointerWithin(args) : closestCorners(args)
        }
        onDragCancel={() => setDragged(null)}
        onDragEnd={(event) => {
          setDragged(null);
          const card = cardOf(event);
          const stage = event.over?.id as Stage | undefined;
          if (stage && stage !== card.stage) {
            move.mutate({ card, stage });
          }
        }}
        onDragStart={(event) => setDragged(cardOf(event))}
        sensors={sensors}
      >
        <div className="guide-columns flex min-h-0 flex-1 overflow-x-auto px-3 max-md:snap-x max-md:snap-mandatory max-md:scroll-px-3">
          {stages.map((stage) => (
            <Column
              cards={data.columns[stage].items}
              filters={boardFilters}
              key={stage}
              onOpen={setPeek}
              openId={peek}
              stage={stage}
              total={data.columns[stage].total}
            />
          ))}
        </div>
        <DragOverlay dropAnimation={null}>
          {dragged && (
            <div className={cn(cardStyle, "cursor-grabbing shadow-float")}>
              <CardFace card={dragged} />
            </div>
          )}
        </DragOverlay>
      </DndContext>
    );
  };

  return (
    <PeekLayout>
      <PageHeader
        detail={data && !peek && `${data.createdThisWeek} added this week`}
        title="Board"
      >
        <FilterBar filters={filters} setFilter={setFilter} />
      </PageHeader>
      {data && total === 0 && !filtered && (
        <p className="mx-4 mt-4 text-muted-foreground text-sm">
          Add your first piece with <span className="text-foreground">New</span>
          , or{" "}
          <Link
            className="text-foreground underline underline-offset-4"
            href="/settings"
          >
            connect your agent
          </Link>{" "}
          and it will fill this board as it works.
        </p>
      )}
      {body()}
    </PeekLayout>
  );
};
