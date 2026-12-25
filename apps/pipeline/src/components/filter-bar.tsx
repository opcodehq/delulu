import { Button } from "@delulu/design-system/components/ui/button";
import { cn } from "@delulu/design-system/lib/utils";
import { Icon } from "@delulu/design-system/providers/icon";
import { ArrowDown01Icon, Cancel01Icon, Search01Icon } from "@delulu/icons";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Filters } from "../lib/queries.ts";
import {
  type Choice,
  ChoiceMenu,
  formatChoices,
  platformChoices,
  stageChoices,
} from "./choice-menu.tsx";

const ANY = "any";
type Name = keyof Filters;

const FilterMenu = ({
  label,
  choices,
  value,
  onChange,
}: {
  label: string;
  choices: readonly Choice<string>[];
  value?: string;
  onChange: (value?: string) => void;
}) => {
  const current = choices.find((choice) => choice.value === value);
  return (
    <ChoiceMenu
      choices={[
        { value: ANY, label: `Any ${label.toLowerCase()}` },
        ...choices,
      ]}
      className={cn(
        "bg-card text-[0.8125rem] shadow-card",
        current ? "font-medium ring-[1.5px] ring-primary" : "text-foreground/85"
      )}
      label={label}
      onChange={(next) => onChange(next === ANY ? undefined : next)}
      value={value ?? ANY}
    >
      {current?.icon}
      <span className="truncate">{current?.label ?? label}</span>
      <Icon
        className="text-muted-foreground"
        icon={ArrowDown01Icon}
        size={14}
      />
    </ChoiceMenu>
  );
};

export const FilterBar = ({
  filters,
  setFilter,
  withStage = false,
  children,
}: {
  filters: Filters;
  setFilter: (name: Name, value: string | undefined) => void;
  withStage?: boolean;
  children?: ReactNode;
}) => {
  const [search, setSearch] = useState(filters.search ?? "");
  const sent = useRef(filters.search ?? "");
  useEffect(() => {
    if (search === sent.current) {
      return;
    }
    const timer = setTimeout(() => {
      sent.current = search;
      setFilter("search", search.trim() || undefined);
    }, 250);
    return () => clearTimeout(timer);
  }, [search, setFilter]);
  // Follow Back, Forward and Clear.
  useEffect(() => {
    const next = filters.search ?? "";
    if (next !== sent.current.trim()) {
      sent.current = next;
      setSearch(next);
    }
  }, [filters.search]);

  const active = (["platform", "format", "tag", "stage", "search"] as const)
    .filter((name) => withStage || name !== "stage")
    .filter((name) => filters[name]);
  return (
    <div className="flex flex-wrap items-center gap-1.5 max-md:w-full">
      {withStage && (
        <FilterMenu
          choices={stageChoices}
          label="Stage"
          onChange={(value) => setFilter("stage", value)}
          value={filters.stage}
        />
      )}
      <FilterMenu
        choices={platformChoices}
        label="Platform"
        onChange={(value) => setFilter("platform", value)}
        value={filters.platform}
      />
      <FilterMenu
        choices={formatChoices}
        label="Format"
        onChange={(value) => setFilter("format", value)}
        value={filters.format}
      />
      {filters.tag && (
        <Button
          aria-label={`Remove tag filter ${filters.tag}`}
          onClick={() => setFilter("tag", undefined)}
          variant="ghost"
        >
          #{filters.tag}
          <Icon icon={Cancel01Icon} size={13} />
        </Button>
      )}
      {active.length > 1 && (
        <Button
          className="text-muted-foreground"
          onClick={() => {
            // Also drops text typed a moment ago that has not been applied.
            sent.current = "";
            setSearch("");
            for (const name of active) {
              setFilter(name, undefined);
            }
          }}
          variant="ghost"
        >
          Clear
        </Button>
      )}
      {children}
      <label className="flex h-[var(--control-height,2.25rem)] w-36 items-center gap-2 rounded-md bg-card px-2.5 text-muted-foreground shadow-card focus-within:ring-2 focus-within:ring-ring max-md:order-first max-md:mb-1 max-md:ml-0 max-md:w-full">
        <Icon icon={Search01Icon} size={15} />
        <input
          aria-label="Filter by text"
          className="w-full bg-transparent text-[0.8125rem] text-foreground outline-none max-md:text-base"
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Filter"
          value={search}
        />
      </label>
    </div>
  );
};
