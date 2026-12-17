"use client";

import { useAuth } from "@delulu/auth";
import { type ReactNode, useEffect, useState } from "react";
import { draftStorageKey, useStore } from "@/features/publishing/store";
import { PageLoading } from "@/shell/loading";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspace } from "@/shell/providers/workspace";
import { useResourceAtom } from "@/shell/state/resources";

interface StoreProviderProps {
  children: ReactNode;
}

export function StoreProvider({ children }: StoreProviderProps) {
  const [hydratedKey, setHydratedKey] = useState<string | null>(null);
  const { userId } = useAuth();
  const { resources } = useApiClient();
  const { workspaceId } = useWorkspace();

  const key =
    userId && workspaceId ? draftStorageKey(userId, workspaceId) : null;
  const connections = useResourceAtom({
    ...resources.connections.all(workspaceId ?? ""),
    enabled: workspaceId !== null,
  });

  // Refreshing the account list must not reset an in-flight upload.
  useEffect(() => {
    if (key) {
      useStore.persist.rehydrate(key);
    }
    setHydratedKey(key);
  }, [key]);

  useEffect(() => {
    if (key && connections.data) {
      useStore
        .getState()
        .cleanupDeletedProviders(
          connections.data.data.map((provider) => provider.id)
        );
    }
  }, [connections.data, key]);

  if (!key || hydratedKey !== key || !connections.data) {
    return <PageLoading label="Loading editor" />;
  }

  return <>{children}</>;
}
