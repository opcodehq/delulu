import {
  type ComposerPostConnection,
  makeComposerPostWrite,
} from "@delulu/client";
import {
  DEFAULT_GOOGLE_BUSINESS_SETTINGS,
  googleBusinessSubmissionIssues,
} from "@delulu/core/publishing/google-business";
import { validateTwitterContent } from "@delulu/core/publishing/twitter";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { useUsageLimit } from "@/features/billing/use-usage-limits";
import {
  getPlatformsInDefault,
  shouldDefaultUseMultiPostLayout,
  shouldUseMultiPostLayout,
} from "@/features/publishing/platform-rules";
import { cacheSavedPost } from "@/features/publishing/post-cache";
import {
  useDateTime,
  usePost,
  useSelectedSocialProviders,
  useStore,
} from "@/features/publishing/store";
import type { PostView } from "@/shared/workspace-views";
import { useAppRouter as useRouter } from "@/shell/navigation/route-transition";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspace } from "@/shell/providers/workspace";
import {
  useMutationAtom,
  useResourceAtom,
  useResourceRegistry,
} from "@/shell/state/resources";

export function usePostActions() {
  const { date } = useDateTime();
  const post = usePost();
  const selected = useSelectedSocialProviders();
  const draftVersion = useStore((state) => state.draftVersion);
  const selectedPublicationStatus = useStore(
    (state) => state.selectedPublicationStatus
  );
  const publicationStarted = useStore((state) => state.publicationStarted);
  const providerSettings = useStore((state) => state.providerSettings);
  const { id: postId } = useParams<{ id: string | undefined }>();
  const replacesSelectedPublication = Boolean(
    postId &&
      selectedPublicationStatus &&
      !["draft", "changes_requested"].includes(selectedPublicationStatus)
  );
  const router = useRouter();
  const registry = useResourceRegistry();
  const { workspaceId } = useWorkspace();
  const { resources } = useApiClient();
  const connections = useResourceAtom({
    ...resources.connections.all(workspaceId ?? ""),
    enabled: Boolean(workspaceId),
  });
  const usage = useResourceAtom({
    ...resources.billing.usage(workspaceId ?? ""),
    enabled: Boolean(workspaceId),
  });
  const createPost = useMutationAtom(resources.posts.create(workspaceId ?? ""));
  const updatePost = useMutationAtom(
    resources.posts.update(workspaceId ?? "", postId ?? "")
  );
  const [isProcessing, setIsProcessing] = useState(false);

  const monthlyPostsCount = usage.data?.usage.monthlyPosts ?? 0;
  const monthlyPostsLimit = useUsageLimit("monthlyPosts", monthlyPostsCount);
  const isAtPostLimit = !(
    monthlyPostsLimit.isUnlimited || monthlyPostsLimit.allowed
  );

  const write = async (
    scheduledAt: string | null,
    intent: "draft" | "schedule" | "publish_now"
  ) => {
    const isDraft = intent === "draft";
    if (!workspaceId) {
      throw new Error("Select a workspace before saving a post");
    }
    if (!isDraft && isAtPostLimit) {
      throw new Error("You have reached your monthly post limit");
    }
    const byId = new Map(
      (connections.data?.data ?? []).map((item) => [item.id, item])
    );
    const platformsInDefault = getPlatformsInDefault(
      selected,
      post.alternativeContent
    );
    if (
      !isDraft &&
      post.content.length > 1 &&
      platformsInDefault.length > 0 &&
      !shouldDefaultUseMultiPostLayout(platformsInDefault)
    ) {
      throw new Error(
        "A selected account does not support threads. Remove the extra posts or create platform-specific content."
      );
    }
    const incompatibleAlternative = post.alternativeContent.find(
      (item) =>
        item.content.length > 1 &&
        !shouldUseMultiPostLayout(item.socialProvider.socialType, [])
    );
    if (!isDraft && incompatibleAlternative) {
      throw new Error(
        `${incompatibleAlternative.socialProvider.name} does not support threaded content. Keep one post for this account.`
      );
    }

    const toSegments = (items: typeof post.content) =>
      [...items]
        .sort((left, right) => left.order - right.order)
        .map((item) => ({
          text: item.text,
          title: item.title,
          tags: item.tags,
          delayMinutes: item.delayMinutes,
          media: item.media.flatMap((media) =>
            media.id
              ? [
                  {
                    id: media.id,
                    altText: media.altText,
                    thumbnailMediaId: media.thumbnailMediaId,
                    thumbnailTimestamp: media.thumbnailTimestamp,
                  },
                ]
              : []
          ),
        }));
    const targets = selected.map((item) => {
      const connection = byId.get(item.socialId);
      if (!connection) {
        throw new Error(`Connection ${item.name} is no longer available`);
      }
      const configured = providerSettings[connection.id];
      const settings =
        configured?.type === connection.platform
          ? ({
              platform: configured.type,
              values: configured.settings,
            } as ComposerPostConnection["settings"])
          : undefined;
      const alternative = post.alternativeContent.find(
        (content) => content.socialProvider.socialId === connection.id
      );
      if (!isDraft && configured?.type === "TWITTER") {
        const content = alternative?.content ?? post.content;
        const errors = validateTwitterContent(configured.settings, content);
        if (errors.length) {
          throw new Error(errors.join("; "));
        }
      }
      if (!isDraft && connection.platform === "GOOGLE_BUSINESS") {
        const errors = googleBusinessSubmissionIssues(
          configured?.type === "GOOGLE_BUSINESS"
            ? configured.settings
            : DEFAULT_GOOGLE_BUSINESS_SETTINGS,
          alternative?.content ?? post.content,
          (item) => item.mediaType
        );
        if (errors.length) {
          throw new Error(`${item.name}: ${errors.join("; ")}`);
        }
      }
      return {
        id: connection.id,
        platform: connection.platform,
        settings,
        segments: alternative ? toSegments(alternative.content) : undefined,
      };
    });
    const payload = makeComposerPostWrite({
      segments: toSegments(post.content),
      connections: targets,
      intent,
      scheduledAt,
      source: "app",
    });
    const result = postId
      ? await updatePost.mutateAsync({
          ...payload,
          expectedDraftVersion: draftVersion,
          replaceSelectedRevision: intent !== "draft",
        })
      : await createPost.mutateAsync(payload);
    cacheSavedPost(registry, resources, result);
    return result;
  };

  const run = async (
    action: () => Promise<PostView>,
    success: string,
    failure: string
  ) => {
    try {
      setIsProcessing(true);
      const saved = await action();
      toast.success(success);
      router.push(`/posts?status=${saved.status}`);
    } catch (error) {
      toast.error(failure, {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setIsProcessing(false);
    }
  };

  return {
    handlePostNow: () =>
      run(
        () => write(null, "publish_now"),
        "Post sent for processing, will be published shortly.",
        "Failed to publish post"
      ),
    handleSchedulePost: () =>
      date
        ? run(
            () => write(date.toISOString(), "schedule"),
            "Post scheduled successfully",
            "Failed to schedule post"
          )
        : Promise.resolve(),
    handleSaveAsDraft: () =>
      run(
        () => write(null, "draft"),
        postId ? "Post updated successfully" : "Post saved successfully",
        postId ? "Failed to update post" : "Failed to save post"
      ),
    isProcessing,
    replacesSelectedPublication,
    publicationStarted,
    isAtPostLimit,
    date,
    postId,
  };
}
