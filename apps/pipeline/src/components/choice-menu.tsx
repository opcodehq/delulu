import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@delulu/design-system/components/ui/dropdown-menu";
import { socialDisplayNames } from "@delulu/design-system/lib/social-config";
import { cn } from "@delulu/design-system/lib/utils";
import type { CSSProperties, ReactNode } from "react";
import {
  type Format,
  formatLabels,
  formats,
  type Platform,
  platforms,
  type Stage,
  stageLabels,
  stages,
} from "../../shared/content.ts";
import { PlatformIcon, StageMark, stagePill } from "./marks.tsx";

export interface Choice<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly icon?: ReactNode;
}

export const stageChoices: Choice<Stage>[] = stages.map((value) => ({
  value,
  label: stageLabels[value],
  icon: <StageMark stage={value} />,
}));
export const formatChoices: Choice<Format>[] = formats.map((value) => ({
  value,
  label: formatLabels[value],
}));
export const platformChoices: Choice<Platform>[] = platforms.map((value) => ({
  value,
  label: socialDisplayNames[value],
  icon: <PlatformIcon platform={value} />,
}));

const triggerStyle =
  "flex h-[var(--control-height,2.25rem)] max-w-full items-center gap-2 rounded-md px-2 text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-accent";

/** A full-width settings row: name on the left, current value on the right. */
export const rowTriggerStyle =
  "flex h-10 w-full items-center gap-2 px-4 text-sm outline-none transition-colors hover:bg-muted focus-visible:bg-accent data-[state=open]:bg-muted max-md:h-11";

interface MenuProps {
  /** Announced before the current value. */
  readonly label: string;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly children: ReactNode;
}

export const ChoiceMenu = <T extends string>({
  label,
  className,
  style,
  children,
  choices,
  value,
  onChange,
}: MenuProps & {
  readonly choices: readonly Choice<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger
      aria-label={`${label}: ${choices.find((item) => item.value === value)?.label ?? "Any"}`}
      className={cn(triggerStyle, className)}
      style={style}
    >
      {children}
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="z-[70] min-w-44">
      <DropdownMenuRadioGroup
        onValueChange={(next) => onChange(next as T)}
        value={value}
      >
        {choices.map((choice) => (
          <DropdownMenuRadioItem key={choice.value} value={choice.value}>
            {choice.icon}
            {choice.label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
);

export const PlatformMenu = ({
  label,
  className,
  children,
  value,
  onChange,
}: MenuProps & {
  readonly value: readonly Platform[];
  readonly onChange: (value: Platform[]) => void;
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger
      aria-label={`${label}: ${value.map((item) => socialDisplayNames[item]).join(", ") || "None"}`}
      className={cn(triggerStyle, className)}
    >
      {children}
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="z-[70] min-w-52">
      {platformChoices.map((choice) => (
        <DropdownMenuCheckboxItem
          checked={value.includes(choice.value)}
          key={choice.value}
          onCheckedChange={(checked) =>
            onChange(
              checked
                ? [...value, choice.value]
                : value.filter((item) => item !== choice.value)
            )
          }
          // Stay open so several can be picked in one go.
          onSelect={(event) => event.preventDefault()}
        >
          {choice.icon}
          {choice.label}
        </DropdownMenuCheckboxItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

export const StageSelect = ({
  stage,
  onChange,
  className,
}: {
  stage: Stage;
  onChange: (stage: Stage) => void;
  className?: string;
}) => (
  <ChoiceMenu
    choices={stageChoices}
    className={cn("gap-1.5 font-medium text-[0.8125rem]", className)}
    label="Stage"
    onChange={onChange}
    style={stagePill(stage)}
    value={stage}
  >
    <StageMark stage={stage} />
    {stageLabels[stage]}
  </ChoiceMenu>
);
