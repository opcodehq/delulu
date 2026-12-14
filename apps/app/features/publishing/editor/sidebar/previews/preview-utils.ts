"use client";

import type { SupportedSocialPlatform } from "@delulu/design-system/lib/social-config";
import { contentForAccount } from "@/features/publishing/custom-content";
import {
  usePost,
  useSelectedSocialProviders,
} from "@/features/publishing/store";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspace } from "@/shell/providers/workspace";
import { useResourceAtom } from "@/shell/state/resources";

export function formatNumber(num: number) {
  if (num >= 1_000_000) {
    return `${(num / 1_000_000).toFixed(1)}M`;
  }
  if (num >= 1000) {
    return `${(num / 1000).toFixed(1)}K`;
  }
  return num.toString();
}

/**
 * Preview data hook. When `postData` is provided, derives preview data from the
 * supplied revision. The editor uses the selected connection and its own draft.
 */
export function usePreviewData(
  socialType: SupportedSocialPlatform,
  postData?: {
    content: Array<{
      text: string;
      media: Array<{
        url?: string;
        bucketKey?: string;
        mediaType: "IMAGE" | "VIDEO" | "DOCUMENT";
        altText?: string;
      }>;
    }>;
    socialProviders?: Array<{
      _id: string;
      socialType: string;
      username?: string;
      fullName?: string;
      profileImage?: string;
    }>;
  },
  socialId?: string
) {
  const storePost = usePost();
  const selectedProviders = useSelectedSocialProviders();
  const { workspaceId } = useWorkspace();
  const { resources } = useApiClient();
  const connections = useResourceAtom({
    ...resources.connections.all(workspaceId ?? ""),
    enabled: !postData && Boolean(workspaceId),
  });
  if (postData) {
    return {
      segments: postData.content,
      provider: postData.socialProviders?.find(
        (p) => p.socialType === socialType
      ),
    };
  }

  const selected = selectedProviders.find(
    (item) =>
      item.socialType === socialType &&
      (socialId === undefined || item.socialId === socialId)
  );
  if (!selected) {
    return { segments: [], provider: undefined };
  }
  const account = connections.data?.data.find(
    (item) => item.id === selected.socialId
  );
  return {
    segments: contentForAccount(storePost, selected.socialId),
    provider: {
      fullName: account?.displayName ?? selected.name,
      username: account?.username ?? undefined,
      profileImage: undefined,
    },
  };
}
