import { SocialIcon } from "@delulu/design-system/components/ui/social-icon";
import {
  type SupportedSocialPlatform,
  socialDisplayNames,
} from "@delulu/design-system/lib/social-config";
import { cn } from "@delulu/design-system/lib/utils";
import type { Platform, Stage } from "../../shared/content.ts";

const progress: Record<Stage, number> = {
  idea: 0,
  scripting: 0.33,
  created: 0.66,
  scheduled: 0.85,
  posted: 1,
};
const RADIUS = 3;
const LENGTH = 2 * Math.PI * RADIUS;

/** A ring that fills as content moves toward posted. */
export const StageMark = ({
  stage,
  className,
}: {
  stage: Stage;
  className?: string;
}) => (
  <svg
    aria-hidden="true"
    className={cn("size-3.5 shrink-0", className)}
    style={{ color: `var(--stage-${stage})` }}
    viewBox="0 0 16 16"
  >
    {stage === "posted" ? (
      <>
        <circle cx="8" cy="8" fill="currentColor" r="7" />
        <path
          d="m5 8.2 2.1 2.1L11 6.2"
          fill="none"
          stroke="var(--card)"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.6"
        />
      </>
    ) : (
      <>
        <circle
          cx="8"
          cy="8"
          fill="none"
          r="6.2"
          stroke="currentColor"
          strokeDasharray={stage === "idea" ? "2.2 2.1" : undefined}
          strokeWidth="1.6"
        />
        <circle
          cx="8"
          cy="8"
          fill="none"
          r={RADIUS / 2 + 0.25}
          stroke="currentColor"
          strokeDasharray={`${(progress[stage] * LENGTH * 1.75) / 3} 99`}
          strokeWidth={RADIUS + 0.5}
          transform="rotate(-90 8 8)"
        />
      </>
    )}
  </svg>
);

/** A stage's name in its own colour. */
export const stagePill = (stage: Stage) => ({
  color: `color-mix(in oklab, var(--stage-${stage}), var(--foreground) 32%)`,
  backgroundColor: `color-mix(in oklab, var(--stage-${stage}), transparent 87%)`,
});

export const PlatformIcon = ({
  platform,
  className,
}: {
  platform: SupportedSocialPlatform;
  className?: string;
}) => <SocialIcon className={cn("size-3.5", className)} type={platform} />;

export const PlatformIcons = ({
  platforms,
}: {
  platforms: readonly Platform[];
}) => (
  <span className="flex items-center gap-1.5">
    {platforms.map((platform) => (
      <span
        aria-label={socialDisplayNames[platform]}
        key={platform}
        role="img"
        title={socialDisplayNames[platform]}
      >
        <PlatformIcon platform={platform} />
      </span>
    ))}
  </span>
);

/** Handles a platform Delulu may add before this app knows about it. */
export const AnyPlatformIcon = ({ platform }: { platform: string }) =>
  platform in socialDisplayNames ? (
    <PlatformIcon platform={platform as SupportedSocialPlatform} />
  ) : null;
