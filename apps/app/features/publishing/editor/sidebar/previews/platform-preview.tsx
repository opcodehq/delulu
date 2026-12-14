"use client";

import type { SupportedSocialPlatform } from "@delulu/design-system/lib/social-config";
import { contentForAccount } from "@/features/publishing/custom-content";
import { FacebookPreview } from "@/features/publishing/editor/sidebar/previews/facebook-preview";
import { InstagramPreview } from "@/features/publishing/editor/sidebar/previews/instagram-preview";
import { LinkedInPreview } from "@/features/publishing/editor/sidebar/previews/linkedin-preview";
import { ThreadsPreview } from "@/features/publishing/editor/sidebar/previews/threads-preview";
import { TikTokPreview } from "@/features/publishing/editor/sidebar/previews/tiktok-preview";
import { TwitterPreview } from "@/features/publishing/editor/sidebar/previews/twitter-preview";
import { YouTubePreview } from "@/features/publishing/editor/sidebar/previews/youtube-preview";
import { usePost } from "@/features/publishing/store";

interface PlatformPreviewProps {
  socialId: string;
  socialType: SupportedSocialPlatform;
}

function GenericPreview({ socialType, socialId }: PlatformPreviewProps) {
  const content = contentForAccount(usePost(), socialId)[0];
  const media = content?.media[0];
  const hasVideo = media?.mediaType === "VIDEO";
  const hasImage = media?.mediaType === "IMAGE";

  if (!content) {
    return null;
  }

  return (
    <div className="flex items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-lg border bg-card p-4">
        <p className="mb-2 font-semibold text-sm capitalize">
          {socialType.toLowerCase()} Preview
        </p>
        {socialType === "PINTEREST" && content.title && (
          <p className="break-words font-medium text-sm">{content.title}</p>
        )}
        {content.text ? (
          <p className="break-words text-sm">{content.text}</p>
        ) : (
          !(media || content.title) && (
            <p className="text-sm">No content yet...</p>
          )
        )}
        {(hasVideo || hasImage) && media?.url && (
          <div className="mt-3 overflow-hidden rounded-lg">
            {hasVideo ? (
              <video
                autoPlay
                className="w-full"
                loop
                muted
                playsInline
                src={media.url}
              />
            ) : (
              <img
                alt="Preview"
                className="w-full object-cover"
                src={media.url}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function PlatformPreview({
  socialType,
  socialId,
}: PlatformPreviewProps) {
  switch (socialType) {
    case "TIKTOK":
      return <TikTokPreview />;
    case "INSTAGRAM":
      return <InstagramPreview />;
    case "TWITTER":
      return <TwitterPreview />;
    case "LINKEDIN":
      return <LinkedInPreview />;
    case "FACEBOOK":
      return <FacebookPreview />;
    case "YOUTUBE":
      return <YouTubePreview />;
    case "THREADS":
      return <ThreadsPreview />;
    default:
      return <GenericPreview socialId={socialId} socialType={socialType} />;
  }
}
