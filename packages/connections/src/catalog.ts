import type { SocialType } from "@delulu/core/publishing/post";
import { blueskyMeta } from "./platforms/bluesky/meta";
import { blueskyRules } from "./platforms/bluesky/rules";
import { facebookMeta } from "./platforms/facebook/meta";
import { facebookRules } from "./platforms/facebook/rules";
import { farcasterMeta } from "./platforms/farcaster/meta";
import { farcasterRules } from "./platforms/farcaster/rules";
import { googleBusinessMeta } from "./platforms/google-business/meta";
import { googleBusinessRules } from "./platforms/google-business/rules";
import { instagramMeta } from "./platforms/instagram/meta";
import { instagramRules } from "./platforms/instagram/rules";
import { linkedinMeta } from "./platforms/linkedin/meta";
import { linkedinRules } from "./platforms/linkedin/rules";
import { pinterestMeta } from "./platforms/pinterest/meta";
import { pinterestRules } from "./platforms/pinterest/rules";
import { snapchatMeta, snapchatRules } from "./platforms/snapchat/rules";
import { threadsMeta } from "./platforms/threads/meta";
import { threadsRules } from "./platforms/threads/rules";
import { tiktokMeta } from "./platforms/tiktok/meta";
import { tiktokRules } from "./platforms/tiktok/rules";
import { twitterMeta } from "./platforms/twitter/meta";
import { twitterRules } from "./platforms/twitter/rules";
import { youtubeMeta } from "./platforms/youtube/meta";
import { youtubeRules } from "./platforms/youtube/rules";
import type {
  PlatformMediaRules,
  PlatformMeta,
  PlatformRules,
  PublishableSocialType,
} from "./types";

export type { PlatformMediaRules } from "./types";

interface PlatformDescription {
  readonly meta: PlatformMeta;
  readonly rules: PlatformRules;
}

/** Browser metadata shares the provider rule objects without loading authorization or queries. */
const catalog: Record<PublishableSocialType, PlatformDescription> = {
  INSTAGRAM: { meta: instagramMeta, rules: instagramRules },
  TWITTER: { meta: twitterMeta, rules: twitterRules },
  THREADS: { meta: threadsMeta, rules: threadsRules },
  PINTEREST: { meta: pinterestMeta, rules: pinterestRules },
  LINKEDIN: { meta: linkedinMeta, rules: linkedinRules },
  TIKTOK: { meta: tiktokMeta, rules: tiktokRules },
  BLUESKY: { meta: blueskyMeta, rules: blueskyRules },
  SNAPCHAT: { meta: snapchatMeta, rules: snapchatRules },
  FARCASTER: { meta: farcasterMeta, rules: farcasterRules },
  YOUTUBE: { meta: youtubeMeta, rules: youtubeRules },
  FACEBOOK: { meta: facebookMeta, rules: facebookRules },
  GOOGLE_BUSINESS: { meta: googleBusinessMeta, rules: googleBusinessRules },
};

export function supportsThread(platform: SocialType): boolean {
  return (
    platform !== "DEFAULT" &&
    platform !== "LENS" &&
    catalog[platform]?.meta.capabilities.supportsThreads === true
  );
}

export function threadIssue(platform: SocialType, count: number) {
  if (count > 1 && !supportsThread(platform)) {
    return "Threads aren't supported. Keep a single post";
  }
  return undefined;
}

export function listConnectionMetadata(): Array<
  PlatformDescription & { readonly id: PublishableSocialType }
> {
  return (Object.keys(catalog) as PublishableSocialType[]).map((id) => ({
    id,
    ...catalog[id],
  }));
}

export function getAllMediaRules(): Partial<
  Record<PublishableSocialType, PlatformMediaRules>
> {
  const out: Partial<Record<PublishableSocialType, PlatformMediaRules>> = {};
  for (const connection of listConnectionMetadata()) {
    out[connection.id] = connection.rules.media;
  }
  return out;
}

export function getAllCharacterLimits(): Partial<
  Record<PublishableSocialType, number | undefined>
> {
  const out: Partial<Record<PublishableSocialType, number | undefined>> = {};
  for (const connection of listConnectionMetadata()) {
    out[connection.id] = connection.rules.maxLength;
  }
  return out;
}
