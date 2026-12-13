"use client";

import { DEFAULT_TIKTOK_SETTINGS } from "@delulu/core/publishing/constants/settings";
import {
  type PromotionContentType,
  promotionContentTypes,
  type TikTokSettings,
  type TiktokPrivacyLevels,
  tikTokPrivacyLevels,
  tikTokPrivacyValues,
} from "@delulu/core/publishing/post";
import {
  Alert,
  AlertDescription,
} from "@delulu/design-system/components/ui/alert";
import { Label } from "@delulu/design-system/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@delulu/design-system/components/ui/select";
import { Switch } from "@delulu/design-system/components/ui/switch";
import { cn } from "@delulu/design-system/lib/utils";
import { Icon } from "@delulu/design-system/providers/icon";
import { InformationCircleIcon } from "@delulu/icons";
import Image from "next/image";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { TikTokConsentBanner } from "@/features/publishing/editor/sidebar/tiktok-consent-banner";
import { usePost, useStore } from "@/features/publishing/store";
import { tikTokAudienceLabels } from "@/features/publishing/tiktok-audiences";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspace } from "@/shell/providers/workspace";
import { useResourceAtom } from "@/shell/state/resources";

interface TikTokSettingsProps {
  hasVideo: boolean;
  providerId: string;
}

export function TikTokSettingsDisplay({ providerId }: { providerId: string }) {
  const post = usePost();
  const content =
    post.alternativeContent.find(
      (item) => item.socialProvider.socialId === providerId
    )?.content ?? post.content;
  const hasVideo = content.some((segment) =>
    segment.media?.some((media) => media.mediaType === "VIDEO")
  );
  const { setProviderSettings, getProviderSettings } = useStore();
  const providerSetting = getProviderSettings(providerId);
  const tiktokSettings =
    providerSetting?.type === "TIKTOK" ? providerSetting.settings : undefined;

  return (
    <TikTokControls
      hasVideo={hasVideo}
      onChange={(settings) =>
        setProviderSettings(providerId, {
          socialProviderId: providerId,
          type: "TIKTOK",
          settings,
        })
      }
      providerId={providerId}
      tiktokSettings={tiktokSettings}
    />
  );
}
export function TikTokControls({
  hasVideo,
  providerId,
  tiktokSettings,
  onChange,
  onReady,
}: TikTokSettingsProps & {
  tiktokSettings?: TikTokSettings;
  onChange: (settings: TikTokSettings) => void;
  onReady?: (id: string, settings: TikTokSettings | undefined) => void;
}) {
  const { resources } = useApiClient();
  const { workspaceId } = useWorkspace();
  const [commercialToggleOn, setCommercialToggleOn] = useState(false);
  // Helper functions to convert between UI state and enum
  const getCommercialContentState = (
    promotionContent: PromotionContentType
  ) => {
    switch (promotionContent) {
      case promotionContentTypes.NONE:
        return {
          hasCommercialContent: commercialToggleOn, // Use toggle state, not promotion content
          yourBrand: false,
          brandedContent: false,
        };
      case promotionContentTypes.SELF:
        return {
          hasCommercialContent: true,
          yourBrand: true,
          brandedContent: false,
        };
      case promotionContentTypes.PAID:
        return {
          hasCommercialContent: true,
          yourBrand: false,
          brandedContent: true,
        };
      case promotionContentTypes.BOTH:
        return {
          hasCommercialContent: true,
          yourBrand: true,
          brandedContent: true,
        };
      default:
        return {
          hasCommercialContent: commercialToggleOn,
          yourBrand: false,
          brandedContent: false,
        };
    }
  };

  const getPromotionContentFromState = (
    hasCommercialContent: boolean,
    yourBrand: boolean,
    brandedContent: boolean
  ): PromotionContentType => {
    if (!hasCommercialContent) {
      return promotionContentTypes.NONE;
    }

    // If both are selected, return BOTH
    if (yourBrand && brandedContent) {
      return promotionContentTypes.BOTH;
    }
    if (brandedContent) {
      return promotionContentTypes.PAID;
    }
    if (yourBrand) {
      return promotionContentTypes.SELF;
    }

    // This shouldn't happen if validation works, but fallback to NONE
    return promotionContentTypes.NONE;
  };

  // Get current UI state
  const commercialContentState = getCommercialContentState(
    tiktokSettings?.promotionContent || promotionContentTypes.NONE
  );

  const creatorInfo = useResourceAtom({
    ...resources.connections.tiktokCreatorInfo(workspaceId ?? "", providerId),
    enabled: Boolean(workspaceId && providerId),
    retry: 1,
  });

  const updateTikTokSettings = useCallback(
    (updates: Partial<TikTokSettings>) => {
      if (!(tiktokSettings || updates.privacy)) {
        toast.info("Choose a privacy level before configuring TikTok options");
        return;
      }
      const currentSettings = tiktokSettings ?? {
        ...DEFAULT_TIKTOK_SETTINGS,
        privacy: updates.privacy as TiktokPrivacyLevels,
      };

      const newSettings = { ...currentSettings, ...updates };

      onChange(newSettings);
    },
    [onChange, tiktokSettings]
  );
  const audiences = tikTokPrivacyValues.filter((value) =>
    creatorInfo.data?.privacy_level_options.includes(value)
  );
  const ready =
    !creatorInfo.isError &&
    tiktokSettings &&
    creatorInfo.data?.privacy_level_options.includes(tiktokSettings.privacy) &&
    !(commercialToggleOn && tiktokSettings.promotionContent === "NONE") &&
    !(creatorInfo.data.comment_disabled && tiktokSettings.allowComments) &&
    !(creatorInfo.data.duet_disabled && tiktokSettings.allowDuet) &&
    !(creatorInfo.data.stitch_disabled && tiktokSettings.allowStitch);
  useEffect(() => {
    onReady?.(providerId, ready ? tiktokSettings : undefined);
  }, [onReady, providerId, ready, tiktokSettings]);

  useEffect(() => {
    if (!(creatorInfo.data && tiktokSettings)) {
      return;
    }
    const normalized = {
      ...tiktokSettings,
      allowComments: creatorInfo.data.comment_disabled
        ? false
        : tiktokSettings.allowComments,
      allowDuet: creatorInfo.data.duet_disabled
        ? false
        : tiktokSettings.allowDuet,
      allowStitch: creatorInfo.data.stitch_disabled
        ? false
        : tiktokSettings.allowStitch,
    };
    if (
      normalized.allowComments !== tiktokSettings.allowComments ||
      normalized.allowDuet !== tiktokSettings.allowDuet ||
      normalized.allowStitch !== tiktokSettings.allowStitch
    ) {
      onChange(normalized);
    }
  }, [creatorInfo.data, onChange, tiktokSettings]);

  const handlePrivacyChange = (value: TiktokPrivacyLevels) => {
    updateTikTokSettings({ privacy: value });
  };

  // New handlers for toggle + switches UI
  const handleCommercialContentToggle = (checked: boolean) => {
    setCommercialToggleOn(checked);

    if (!checked) {
      // Turn off commercial content - set to NONE
      updateTikTokSettings({ promotionContent: promotionContentTypes.NONE });
    }
    // When turned on, leave both checkboxes unchecked (NONE state)
    // User must manually select at least one option
  };

  const handleYourBrandChange = (checked: boolean) => {
    const { hasCommercialContent, brandedContent } = commercialContentState;
    if (hasCommercialContent) {
      setCommercialToggleOn(true);
      const newPromotionContent = getPromotionContentFromState(
        true,
        checked,
        brandedContent
      );
      updateTikTokSettings({ promotionContent: newPromotionContent });
    }
  };

  const handleBrandedContentChange = (checked: boolean) => {
    const { hasCommercialContent, yourBrand } = commercialContentState;
    if (hasCommercialContent) {
      setCommercialToggleOn(true);
      const newPromotionContent = getPromotionContentFromState(
        true,
        yourBrand,
        checked
      );

      updateTikTokSettings({ promotionContent: newPromotionContent });
    }
  };

  // Show loading state while fetching creator info
  if (creatorInfo.isPending && !creatorInfo.data) {
    return (
      <div className="flex h-[400px] items-center justify-center">
        <div className="text-center">
          <div className="mb-2">
            <div className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-current border-r-transparent border-solid motion-reduce:animate-[spin_1.5s_linear_infinite]" />
          </div>
          <p className="text-muted-foreground text-sm">
            Loading TikTok settings...
          </p>
        </div>
      </div>
    );
  }
  if (creatorInfo.isError || !creatorInfo.data || audiences.length === 0) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          TikTok creator settings could not be loaded. Reconnect the account or
          try again before publishing.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <h3 className="font-semibold">TikTok Settings</h3>
        {creatorInfo.data && (
          <div className="flex items-center gap-3 rounded-lg bg-muted/30 p-3">
            {creatorInfo.data.creator_avatar_url && (
              <Image
                alt={creatorInfo.data.creator_nickname ?? "creator avatar"}
                className="h-8 w-8 rounded-full"
                height={32}
                src={creatorInfo.data.creator_avatar_url}
                width={32}
              />
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="truncate font-medium text-sm">
                  {creatorInfo.data.creator_nickname}
                </p>
              </div>
              <p className="text-muted-foreground text-xs">
                @{creatorInfo.data.creator_username}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Privacy Level */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={`tiktok-privacy-${providerId}`}>Privacy Level</Label>
        <Select
          onValueChange={handlePrivacyChange}
          value={
            creatorInfo.data.privacy_level_options.includes(
              tiktokSettings?.privacy ?? ""
            )
              ? tiktokSettings?.privacy
              : ""
          }
        >
          <SelectTrigger id={`tiktok-privacy-${providerId}`}>
            <SelectValue placeholder="Select privacy level" />
          </SelectTrigger>
          <SelectContent>
            {audiences.map((option) => {
              const isSelfOnlyDisabled =
                option === tikTokPrivacyLevels.SELF_ONLY &&
                (tiktokSettings?.promotionContent ===
                  promotionContentTypes.PAID ||
                  tiktokSettings?.promotionContent ===
                    promotionContentTypes.BOTH);

              return (
                <SelectItem
                  className={cn(isSelfOnlyDisabled && "opacity-50")}
                  disabled={isSelfOnlyDisabled}
                  key={option}
                  value={option}
                >
                  <div className="flex w-full items-center justify-between">
                    <span>{tikTokAudienceLabels[option]}</span>
                    {isSelfOnlyDisabled && (
                      <span className="ml-2 text-muted-foreground text-xs">
                        (Not available for branded content)
                      </span>
                    )}
                  </div>
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
      </div>

      {/* Interaction Settings: off by default; photo posts only allow comments. */}
      <div className="space-y-2">
        <Label>Interaction Settings</Label>
        <div className="space-y-3">
          {(
            [
              {
                key: "allowComments",
                label: "Allow Comment",
                creatorDisabled: creatorInfo.data.comment_disabled,
              },
              ...(hasVideo
                ? ([
                    {
                      key: "allowDuet",
                      label: "Allow Duet",
                      creatorDisabled: creatorInfo.data.duet_disabled,
                    },
                    {
                      key: "allowStitch",
                      label: "Allow Stitch",
                      creatorDisabled: creatorInfo.data.stitch_disabled,
                    },
                  ] as const)
                : []),
            ] as const
          ).map((toggle) => (
            <div className="flex items-center space-x-2" key={toggle.key}>
              <Switch
                checked={Boolean(tiktokSettings?.[toggle.key])}
                disabled={!tiktokSettings || Boolean(toggle.creatorDisabled)}
                id={`tiktok-${toggle.key}-${providerId}`}
                onCheckedChange={(checked) =>
                  updateTikTokSettings({ [toggle.key]: checked })
                }
              />
              <Label
                className={cn(
                  "cursor-pointer font-normal text-sm",
                  toggle.creatorDisabled && "cursor-not-allowed opacity-50"
                )}
                htmlFor={`tiktok-${toggle.key}-${providerId}`}
              >
                {toggle.label}
                {toggle.creatorDisabled && (
                  <span className="ml-2 text-muted-foreground text-xs">
                    (Turned off in your TikTok settings)
                  </span>
                )}
              </Label>
            </div>
          ))}
        </div>
      </div>

      {/* AI-generated content label */}
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor={`tiktok-aigc-${providerId}`}>
            AI-generated content
          </Label>
          <p className="text-muted-foreground text-xs">
            TikTok labels the post as AI-generated.
          </p>
        </div>
        <Switch
          checked={tiktokSettings?.isAigc === true}
          disabled={!tiktokSettings}
          id={`tiktok-aigc-${providerId}`}
          onCheckedChange={(isAigc) => updateTikTokSettings({ isAigc })}
        />
      </div>

      {/* Commercial Content Disclosure */}
      <div className="space-y-3">
        <div>
          <Label>Commercial Content Disclosure</Label>
          <p className="mt-1 text-muted-foreground text-xs">
            Indicate whether this content promotes yourself, a brand, product or
            service
          </p>
        </div>

        {/* Main Toggle */}
        <div className="flex items-center space-x-2">
          <Switch
            checked={commercialContentState.hasCommercialContent}
            disabled={!tiktokSettings}
            id={`commercial-content-toggle-${providerId}`}
            onCheckedChange={handleCommercialContentToggle}
          />
          <Label
            className="cursor-pointer font-normal text-sm"
            htmlFor={`commercial-content-toggle-${providerId}`}
          >
            Content Disclosure Setting
          </Label>
        </div>

        {/* Label notification banner - shows when any option is selected */}
        {commercialContentState.hasCommercialContent &&
          (commercialContentState.yourBrand ||
            commercialContentState.brandedContent) && (
            <Alert className="border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-950">
              <Icon
                className="text-blue-600 dark:text-blue-400"
                icon={InformationCircleIcon}
                size={16}
              />
              <AlertDescription className="text-blue-800 dark:text-blue-300">
                Your video will be labeled "
                {commercialContentState.brandedContent
                  ? "Paid partnership"
                  : "Promotional content"}
                ". This cannot be changed once your video is posted.
              </AlertDescription>
            </Alert>
          )}

        {/* Switches when toggle is enabled */}
        {commercialContentState.hasCommercialContent && (
          <div className="ml-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <Label
                  className="cursor-pointer font-normal text-sm"
                  htmlFor={`your-brand-${providerId}`}
                >
                  Your brand
                </Label>
                <p className="text-muted-foreground text-xs">
                  You are promoting yourself or your own business
                </p>
              </div>
              <Switch
                checked={commercialContentState.yourBrand}
                disabled={!tiktokSettings}
                id={`your-brand-${providerId}`}
                onCheckedChange={handleYourBrandChange}
              />
            </div>

            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <Label
                  className="cursor-pointer font-normal text-sm"
                  htmlFor={`branded-content-${providerId}`}
                >
                  Branded content
                </Label>
                <p className="text-muted-foreground text-xs">
                  You are promoting another brand or a third party
                </p>
                {tiktokSettings?.privacy === tikTokPrivacyLevels.SELF_ONLY && (
                  <p className="mt-1 text-muted-foreground text-xs">
                    (Not available for private posts)
                  </p>
                )}
              </div>
              <Switch
                checked={commercialContentState.brandedContent}
                disabled={
                  !tiktokSettings ||
                  tiktokSettings.privacy === tikTokPrivacyLevels.SELF_ONLY
                }
                id={`branded-content-${providerId}`}
                onCheckedChange={handleBrandedContentChange}
              />
            </div>

            {/* Validation message */}
            {commercialContentState.hasCommercialContent &&
              !commercialContentState.yourBrand &&
              !commercialContentState.brandedContent && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-3">
                  <p className="text-amber-800 text-xs">
                    ⚠️ You need to indicate if your content promotes yourself, a
                    third party, or both.
                  </p>
                </div>
              )}
          </div>
        )}
      </div>

      <TikTokConsentBanner
        promotionContent={
          tiktokSettings?.promotionContent ?? promotionContentTypes.NONE
        }
        variant="card"
      />
    </div>
  );
}
