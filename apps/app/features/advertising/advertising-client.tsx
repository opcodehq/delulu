"use client";

import { useAuth } from "@delulu/auth";
import { createGoogleAdsClient, createMetaConsentClient } from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import Link from "next/link";
import { useMemo } from "react";
import { GoogleConnect } from "@/features/advertising/google-connect";
import { MetaConnect } from "@/features/advertising/meta-connect";
import { resolveAuthenticatedToken } from "@/shell/authenticated-token";
import { useWorkspaceSelection } from "@/shell/providers/workspace";
import { resolveApiBaseUrl } from "@/shell/public-api-client";

const apiBaseUrl = resolveApiBaseUrl();

export function AdvertisingClient({
  provider,
}: {
  readonly provider: "meta" | "google";
}) {
  const { getToken, userId, sessionId } = useAuth();
  const { workspaceId } = useWorkspaceSelection();

  const metaClient = useMemo(() => {
    if (!apiBaseUrl) {
      return null;
    }
    return createMetaConsentClient({
      baseUrl: apiBaseUrl,
      getToken: () => resolveAuthenticatedToken(getToken),
    });
  }, [getToken]);

  const googleClient = useMemo(() => {
    if (!apiBaseUrl) {
      return null;
    }
    return createGoogleAdsClient({
      baseUrl: apiBaseUrl,
      getToken: () => resolveAuthenticatedToken(getToken),
    });
  }, [getToken]);

  const origin =
    typeof window !== "undefined"
      ? window.location.origin
      : (process.env.NEXT_PUBLIC_APP_URL ?? "https://staging.delulu.social");

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      <div className="flex flex-col gap-2">
        <h1 className="font-semibold text-2xl tracking-tight">Advertising</h1>
        <p className="text-muted-foreground text-sm">
          Connect and manage Meta Ads and Google Ads accounts for this
          workspace.
        </p>
      </div>

      <div className="flex flex-wrap gap-2 border-b pb-3">
        <Button asChild variant={provider === "meta" ? "default" : "outline"}>
          <Link href="/advertising/meta">Meta Ads</Link>
        </Button>
        <Button asChild variant={provider === "google" ? "default" : "outline"}>
          <Link href="/advertising/google">Google Ads</Link>
        </Button>
      </div>

      {workspaceId && userId && sessionId ? (
        provider === "meta" && metaClient ? (
          <MetaConnect
            client={metaClient}
            redirectUri={`${origin}/advertising/meta`}
            sessionId={sessionId}
            userId={userId}
            workspaceId={workspaceId}
          />
        ) : provider === "google" && googleClient ? (
          <GoogleConnect
            client={googleClient}
            redirectUri={`${origin}/advertising/google`}
            sessionId={sessionId}
            userId={userId}
            workspaceId={workspaceId}
          />
        ) : (
          <p className="text-destructive text-sm">
            Advertising API base URL is not configured.
          </p>
        )
      ) : (
        <p className="text-muted-foreground text-sm">
          Loading workspace session…
        </p>
      )}
    </div>
  );
}
