"use client";

import type { SupportedSocialPlatform } from "@delulu/design-system/lib/social-config";
import { contentForAccount } from "@/features/publishing/custom-content";
import { ComposerSocialPreview } from "@/features/publishing/editor/sidebar/previews/composer-social-preview";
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
    case "INSTAGRAM":
    case "TWITTER":
    case "LINKEDIN":
    case "FACEBOOK":
    case "YOUTUBE":
    case "THREADS":
      return (
        <ComposerSocialPreview
          key={socialId}
          platform={socialType}
          socialId={socialId}
        />
      );
    default:
      return <GenericPreview socialId={socialId} socialType={socialType} />;
  }
}
