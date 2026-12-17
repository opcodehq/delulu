"use client";

import { resourceEffect } from "@delulu/client";
import { SocialTypes } from "@delulu/core/publishing/post";
import { Frame, FrameHeader } from "@delulu/design-system/components/ui/frame";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@delulu/design-system/components/ui/sheet";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@delulu/design-system/components/ui/tabs";
import { format } from "date-fns";
import { Effect } from "effect";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ComposerToolbar } from "@/features/publishing/editor/composer-toolbar";
import { ContentModule } from "@/features/publishing/editor/content-module";
import { AlternativeContentSelector } from "@/features/publishing/editor/network-selector";
import { ReviewBanner } from "@/features/publishing/editor/review-banner";
import { PostSidebar } from "@/features/publishing/editor/sidebar/post-sidebar";
import { SocialIcon } from "@/features/publishing/editor/sidebar/social-icon";
import SocialSelector from "@/features/publishing/editor/sidebar/social-selector";
import type { EditorMediaDetail } from "@/features/publishing/editor-media";
import { getSingleProviderInDefault } from "@/features/publishing/platform-rules";
import {
  postEditorCommands,
  useAlternativeContent,
  useSelectedSocialProviders,
  useStore,
} from "@/features/publishing/store";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspace } from "@/shell/providers/workspace";
import { useResourceAtom } from "@/shell/state/resources";

interface PostCreatorProps {
  postId?: string;
}
const CALENDAR_TIMESTAMP = /^-?(0|[1-9]\d*)$/;

export function PostCreator({ postId }: PostCreatorProps = {}) {
  const searchParams = useSearchParams();
  const calendarScheduledAt = searchParams.get("scheduledAt");
  const alternativeContent = useAlternativeContent();
  const socialProviders = useSelectedSocialProviders();
  const [activeModuleId, setActiveModuleId] = useState<string>("global");
  const [isControlsOpen, setIsControlsOpen] = useState(false);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const loadPost = useStore((state) => state.loadPost);
  const setDateAlongWithTime = useStore((state) => state.setDateAlongWithTime);
  const setTime = useStore((state) => state.setTime);
  const appliedDraftRef = useRef<string | null>(null);
  const [loadedPostKey, setLoadedPostKey] = useState<string | null>(null);
  const { workspaceId } = useWorkspace();
  const { resources } = useApiClient();

  // Get single provider in default for smart labeling (memoized for performance)
  const singleProviderInDefault = useMemo(
    () => getSingleProviderInDefault(socialProviders, alternativeContent),
    [socialProviders, alternativeContent]
  );

  // Fetch post data if in edit mode
  const postData = useResourceAtom({
    ...resources.posts.get(workspaceId ?? "", postId ?? ""),
    enabled: Boolean(workspaceId && postId),
  });
  const connectionData = useResourceAtom({
    ...resources.connections.all(workspaceId ?? ""),
    enabled: Boolean(workspaceId && postId),
  });
  const mediaIds = useMemo(
    () =>
      Array.from(
        new Set(
          (postData.data?.groups ?? []).flatMap((group) =>
            group.segments.flatMap((segment) =>
              segment.media.flatMap((media) => [
                media.id,
                ...(media.thumbnailMediaId ? [media.thumbnailMediaId] : []),
              ])
            )
          )
        )
      ),
    [postData.data]
  );
  const mediaOptions = useMemo(
    () =>
      resourceEffect({
        queryKey: ["workspace", workspaceId, "media", "details", mediaIds],
        effect: () =>
          Effect.all(
            mediaIds.map((id) =>
              resources.media.get(workspaceId ?? "", id).effect()
            ),
            { concurrency: "unbounded" }
          ),
      }),
    [mediaIds, resources, workspaceId]
  );
  const mediaResults = useResourceAtom({
    ...mediaOptions,
    enabled: Boolean(workspaceId && postId && mediaIds.length > 0),
  });
  const mediaById = useMemo(
    () =>
      new Map(
        (mediaResults.data ?? []).map((media) => [
          media.id,
          media satisfies EditorMediaDetail,
        ])
      ),
    [mediaResults.data]
  );

  const loadKey = workspaceId && postId ? `${workspaceId}:${postId}` : null;
  const loadError =
    postData.isError || mediaResults.isError || connectionData.isError;
  // The media picker initializes its editable list on mount. Keep the editor
  // closed until the matching workspace and draft have populated the store.
  useEffect(() => {
    if (!loadKey) {
      setLoadedPostKey(null);
      return;
    }
    if (
      postData.data &&
      loadedPostKey !== loadKey &&
      !loadError &&
      !mediaResults.isPending &&
      !connectionData.isPending
    ) {
      loadPost(postData.data, mediaById, connectionData.data?.data ?? []);
      setLoadedPostKey(loadKey);
    }
  }, [
    postData.data,
    loadKey,
    loadedPostKey,
    loadError,
    loadPost,
    mediaById,
    mediaResults.isPending,
    connectionData.data,
    connectionData.isPending,
  ]);

  // Start a clean, editable post from a public tool handoff.
  useEffect(() => {
    if (postId) {
      return;
    }

    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const fragmentText =
      fragment.get("source") === "social-preview-tool"
        ? fragment.get("text")?.trim().slice(0, 5000)
        : undefined;
    const draft =
      fragmentText ??
      searchParams.get("draft")?.trim().slice(0, 5000) ??
      searchParams.get("text")?.trim().slice(0, 5000);
    if (!draft || appliedDraftRef.current === draft) {
      return;
    }

    appliedDraftRef.current = draft;
    postEditorCommands.applyDraftHandoff(draft);
    if (fragmentText) {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}`
      );
    }
  }, [postId, searchParams]);

  // Handle scheduledAt query parameter from calendar after any text handoff
  // has cleared a previous draft.
  useEffect(() => {
    if (
      postId ||
      !calendarScheduledAt ||
      !CALENDAR_TIMESTAMP.test(calendarScheduledAt)
    ) {
      return;
    }
    const scheduledTime = Number(calendarScheduledAt);
    const scheduledDate = new Date(scheduledTime);
    if (
      Number.isSafeInteger(scheduledTime) &&
      Number.isFinite(scheduledDate.getTime())
    ) {
      setDateAlongWithTime(scheduledDate);
      setTime(format(scheduledDate, "HH:mm"));
    }
  }, [postId, calendarScheduledAt, setDateAlongWithTime, setTime]);

  // Clear stale automation configs for new posts
  useEffect(() => {
    if (!postId) {
      useStore.setState({ automationConfigs: {} });
    }
  }, [postId]);

  const handleTabChange = useCallback(
    (value: string) => {
      if (value !== activeModuleId) {
        setActiveModuleId(value);
      }
    },
    [activeModuleId]
  );

  useEffect(() => {
    // If activeModuleId is not 'global' and not found in alternativeContent
    if (
      activeModuleId !== "global" &&
      !alternativeContent.some(
        (content) => content.socialProvider.socialId === activeModuleId
      )
    ) {
      setActiveModuleId("global");
    }
  }, [alternativeContent, activeModuleId]);

  // Show loading state while fetching post data
  if (postId && !loadError && (!loadKey || loadedPostKey !== loadKey)) {
    return (
      <div className="flex h-full flex-col">
        <ComposerToolbar actionsDisabled postId={postId} />
        <div className="flex flex-1 items-center justify-center">
          <div className="text-muted-foreground">Loading post…</div>
        </div>
      </div>
    );
  }

  if (postId && loadError) {
    return (
      <div className="flex h-full flex-col">
        <ComposerToolbar actionsDisabled postId={postId} />
        <div className="flex flex-1 items-center justify-center px-6 text-center">
          <div>
            <h2 className="font-medium">Unable to load post</h2>
            <p className="mt-1 text-muted-foreground text-sm">
              The post data could not be loaded. Please retry.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <ComposerToolbar
        onOpenControls={() => setIsControlsOpen(true)}
        postId={postId}
      />

      <div className="flex min-h-0 flex-1">
        <Tabs
          className="flex min-h-0 min-w-0 flex-1 flex-col"
          onValueChange={handleTabChange}
          value={activeModuleId}
        >
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {/* Same framed column as PageShell: dotted rails; the framed cards'
                guides bleed 1rem, so a 2rem gap makes them meet. */}
            <main className="mx-auto min-h-full w-full max-w-[860px] space-y-8 border-zinc-950/10 border-x-[1.5px] border-dotted px-4 pt-6 pb-20 md:pb-8 dark:border-white/10">
              {postData.data &&
                ["scheduled", "pending_review", "publishing"].includes(
                  postData.data.status
                ) && (
                  <output className="block rounded-lg bg-muted px-4 py-3 text-sm">
                    <span className="block font-medium">
                      Editing a draft revision
                    </span>
                    <span className="mt-1 block text-muted-foreground">
                      Saving a draft preserves the selected publication and its
                      approval. Use Replace selection to apply these changes
                      before publishing starts.
                    </span>
                  </output>
                )}
              {postData.data?.status === "published" && (
                <div className="rounded-lg bg-amber-50 px-4 py-3 text-amber-900 ring-1 ring-amber-200/80 dark:bg-amber-950/30 dark:text-amber-100 dark:ring-amber-800">
                  <h3 className="font-medium text-sm">Already published</h3>
                  <p className="mt-0.5 text-xs opacity-80">
                    Changes are saved as a new draft and won’t alter the live
                    post.
                  </p>
                </div>
              )}

              {postData.data?.workspaceId && (
                <ReviewBanner
                  organizationId={postData.data.workspaceId}
                  postId={postData.data.id}
                  reviewStatus=""
                />
              )}

              <SocialSelector />

              <Frame aria-label="Post content" role="region">
                {socialProviders.length >= 2 && (
                  <FrameHeader className="px-2 sm:px-3">
                    <div className="min-w-0 flex-1 overflow-x-auto">
                      <TabsList className="h-auto w-max justify-start gap-1 bg-transparent p-0">
                        <TabsTrigger
                          className="h-9 min-w-fit gap-1.5 rounded-md px-3 text-sm data-[state=active]:bg-muted data-[state=active]:shadow-none [@media(pointer:coarse)]:h-11"
                          value="global"
                        >
                          {singleProviderInDefault ? (
                            <>
                              <SocialIcon
                                className="size-4"
                                type={singleProviderInDefault.socialType}
                              />
                              {singleProviderInDefault.name}
                            </>
                          ) : (
                            "All channels"
                          )}
                        </TabsTrigger>
                        {alternativeContent.map((content) => (
                          <TabsTrigger
                            className="h-9 min-w-fit gap-1.5 rounded-md px-3 text-sm data-[state=active]:bg-muted data-[state=active]:shadow-none [@media(pointer:coarse)]:h-11"
                            key={content.socialProvider.socialId}
                            value={content.socialProvider.socialId}
                          >
                            <SocialIcon
                              className="size-4"
                              type={content.socialProvider.socialType}
                            />
                            {content.socialProvider.name}
                          </TabsTrigger>
                        ))}
                      </TabsList>
                    </div>
                    <AlternativeContentSelector />
                  </FrameHeader>
                )}

                <div className="px-4 py-4 sm:px-6 sm:py-5">
                  <TabsContent className="mt-0" value="global">
                    <ContentModule
                      onOpenChannel={setActiveModuleId}
                      socialId="global"
                      socialType={SocialTypes.DEFAULT}
                    />
                  </TabsContent>

                  {alternativeContent.map((content) => (
                    <TabsContent
                      className="mt-0 space-y-4"
                      key={content.socialProvider.socialId}
                      value={content.socialProvider.socialId}
                    >
                      <p className="text-muted-foreground text-xs">
                        Custom version for {content.socialProvider.name}. Edits
                        here don’t change the other channels.
                      </p>
                      <ContentModule
                        socialId={content.socialProvider.socialId}
                        socialType={content.socialProvider.socialType}
                      />
                    </TabsContent>
                  ))}
                </div>
              </Frame>
            </main>
          </div>
        </Tabs>

        <aside
          aria-label="Post settings"
          className="hidden w-[340px] shrink-0 flex-col border-border/80 border-l bg-background lg:flex xl:w-[360px]"
        >
          <div className="min-h-0 flex-1">
            <PostSidebar
              inlinePreview
              organizationId={postData.data?.workspaceId}
              postId={postId}
              view="controls"
            />
          </div>
        </aside>
      </div>

      <Sheet onOpenChange={setIsControlsOpen} open={isControlsOpen}>
        <SheetContent className="w-[min(94vw,420px)] gap-0 border-border/80 p-0 sm:max-w-[420px] lg:hidden">
          <SheetHeader className="border-border/80 border-b pr-12">
            <SheetTitle>Post settings</SheetTitle>
            <SheetDescription>
              Timing, readiness and channel options.
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1">
            <PostSidebar
              onOpenPreview={() => {
                setIsControlsOpen(false);
                setIsPreviewOpen(true);
              }}
              organizationId={postData.data?.workspaceId}
              postId={postId}
              showPreviewAction
              view="controls"
            />
          </div>
        </SheetContent>
      </Sheet>

      <Sheet onOpenChange={setIsPreviewOpen} open={isPreviewOpen}>
        <SheetContent className="w-[min(94vw,480px)] gap-0 border-border/80 p-0 sm:max-w-[480px]">
          <SheetHeader className="border-border/80 border-b pr-12">
            <SheetTitle>Post preview</SheetTitle>
            <SheetDescription>
              Review how the selected channel will look.
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1">
            <PostSidebar
              organizationId={postData.data?.workspaceId}
              postId={postId}
              view="preview"
            />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
