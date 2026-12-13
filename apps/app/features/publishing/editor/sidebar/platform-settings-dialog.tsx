"use client";

import type { SocialType } from "@delulu/core/publishing/post";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@delulu/design-system/components/ui/dialog";
import { GoogleBusinessSettingsDisplay } from "@/features/publishing/editor/sidebar/google-business-settings";
import { InstagramSettingsDisplay } from "@/features/publishing/editor/sidebar/instagram-settings";
import { PinterestSettingsDisplay } from "@/features/publishing/editor/sidebar/pinterest-settings";
import { TikTokSettingsDisplay } from "@/features/publishing/editor/sidebar/tiktok-settings";
import { YouTubeSettingsDisplay } from "@/features/publishing/editor/sidebar/youtube-settings";
import { usePost } from "@/features/publishing/store";
import { BlueskySettingsDisplay } from "./bluesky-settings";
import { FacebookSettingsDisplay } from "./facebook-settings";
import { LinkedInSettingsDisplay } from "./linkedin-settings";
import { SnapchatSettingsDisplay } from "./snapchat-settings";
import { ThreadsSettingsDisplay } from "./threads-settings";

interface PlatformSettingsDialogProps {
  platform: SocialType;
  socialId: string;
  platformName: string;
  isOpen: boolean;
  onClose: () => void;
}

export function PlatformSettingsDialog({
  platform,
  socialId,
  platformName,
  isOpen,
  onClose,
}: PlatformSettingsDialogProps) {
  const post = usePost();
  const content =
    post.alternativeContent.find(
      (item) => item.socialProvider.socialId === socialId
    )?.content ?? post.content;
  const media = content[0]?.media;
  const isReel = media?.length === 1 && media[0]?.mediaType === "VIDEO";
  const hasVideo = content.some((content) =>
    content.media?.some((media) => media.mediaType === "VIDEO")
  );
  const renderSettings = () => {
    switch (platform) {
      case "TIKTOK":
        return (
          <TikTokSettingsDisplay hasVideo={hasVideo} providerId={socialId} />
        );
      case "LINKEDIN":
        return <LinkedInSettingsDisplay providerId={socialId} />;
      case "INSTAGRAM":
        return (
          <InstagramSettingsDisplay isReel={isReel} providerId={socialId} />
        );
      case "THREADS":
        return (
          <ThreadsSettingsDisplay
            hasMedia={Boolean(media?.length)}
            providerId={socialId}
          />
        );
      case "BLUESKY":
        return <BlueskySettingsDisplay providerId={socialId} />;
      case "FACEBOOK":
        return (
          <FacebookSettingsDisplay providerId={socialId} segments={content} />
        );
      case "YOUTUBE":
        return <YouTubeSettingsDisplay providerId={socialId} />;
      case "SNAPCHAT":
        return <SnapchatSettingsDisplay providerId={socialId} />;
      case "PINTEREST":
        return <PinterestSettingsDisplay providerId={socialId} />;
      case "GOOGLE_BUSINESS":
        return <GoogleBusinessSettingsDisplay providerId={socialId} />;
      default:
        return (
          <div className="py-8 text-center text-muted-foreground text-sm">
            No settings available for {platformName}
          </div>
        );
    }
  };

  return (
    <Dialog modal={false} onOpenChange={onClose} open={isOpen}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{platformName} Settings</DialogTitle>
        </DialogHeader>
        <div className="max-h-[70vh] space-y-4 overflow-y-auto">
          {renderSettings()}
        </div>
      </DialogContent>
    </Dialog>
  );
}
