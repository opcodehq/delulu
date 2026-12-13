"use client";

import { useAuth } from "@delulu/auth";
import { type ApiClient, runEffect } from "@delulu/client";
import {
  type BrandPresentation,
  reviewAliasPattern,
} from "@delulu/core/domain/brand";
import type { Effect } from "effect";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPublicApiClient } from "@/shell/public-api-client";

const readSharedPost = (
  client: ApiClient,
  token: string,
  signedIn: boolean
) => {
  const request = { params: { token } };
  return signedIn
    ? client.shareLinks.view(request)
    : client.publicShares.view(request);
};

export type SharedPost = Effect.Success<ReturnType<typeof readSharedPost>>;
export type SharedComment = SharedPost["comments"][number];

export type SharedPostState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly post: SharedPost }
  | {
      readonly status: "sign-in" | "forbidden";
      readonly brand?: BrandPresentation;
    }
  | { readonly status: "expired" }
  | { readonly status: "missing" }
  | { readonly status: "error" };

const tagOf = (error: unknown) =>
  typeof error === "object" && error !== null && "_tag" in error
    ? String((error as { _tag: unknown })._tag)
    : null;

const stateForError = (error: unknown): SharedPostState => {
  switch (tagOf(error)) {
    case "UnauthorizedError":
      return { status: "sign-in" };
    case "ForbiddenError":
      return { status: "forbidden" };
    case "ShareLinkExpiredError":
      return { status: "expired" };
    case "NotFoundError":
      return { status: "missing" };
    default:
      return { status: "error" };
  }
};

/**
 * Loads a shared post. Signed-in visitors use their session (required for
 * members-only links and to comment under their own name); everyone else uses
 * the public endpoint. Refetches when the tab regains focus so the preview
 * always reflects the latest edits.
 */
export function useSharedPost(token: string) {
  const { getToken, isLoaded, isSignedIn } = useAuth();
  const client = useMemo(() => createPublicApiClient(getToken), [getToken]);
  const [state, setState] = useState<SharedPostState>({ status: "loading" });
  const latestRequest = useRef(0);
  const signedIn = Boolean(isSignedIn);

  const accessState = useCallback(
    async (next: SharedPostState): Promise<SharedPostState> => {
      if (
        !reviewAliasPattern.test(token) ||
        (next.status !== "sign-in" && next.status !== "forbidden")
      ) {
        return next;
      }
      try {
        const brand = await runEffect(
          client.publicShares.brand({ params: { token } })
        );
        return { ...next, brand };
      } catch (error) {
        return stateForError(error).status === "missing"
          ? { status: "missing" }
          : { status: "error" };
      }
    },
    [client, token]
  );

  const load = useCallback(async () => {
    const request = ++latestRequest.current;
    try {
      const post = await runEffect(readSharedPost(client, token, signedIn));
      if (request === latestRequest.current) {
        setState({ status: "ready", post });
      }
    } catch (error) {
      if (request !== latestRequest.current) {
        return;
      }
      const next = stateForError(error);
      if (next.status === "error") {
        setState((current) => (current.status === "ready" ? current : next));
        return;
      }
      // Drop protected content immediately, even if the public brand read stalls.
      setState({ status: "loading" });
      const result = await accessState(next);
      if (request === latestRequest.current) {
        setState(result);
      }
    }
  }, [accessState, client, signedIn, token]);

  useEffect(() => {
    if (!isLoaded) {
      return;
    }
    load();
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        load();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [isLoaded, load]);

  const addComment = useCallback(
    async (input: { body: string; authorName: string }) => {
      const comment = await runEffect(
        signedIn
          ? client.shareLinks.comment({
              params: { token },
              payload: { body: input.body },
            })
          : client.publicShares.comment({
              params: { token },
              payload: input,
            })
      ).catch(async (error: unknown) => {
        const next = stateForError(error);
        if (next.status !== "error") {
          // A pending refresh must not restore a preview after access was denied.
          const request = ++latestRequest.current;
          setState({ status: "loading" });
          const result = await accessState(next);
          if (request === latestRequest.current) {
            setState(result);
          }
        }
        throw error;
      });
      setState((current) =>
        current.status === "ready"
          ? {
              status: "ready",
              post: {
                ...current.post,
                comments: [...current.post.comments, comment],
              },
            }
          : current
      );
      return comment;
    },
    [accessState, client, signedIn, token]
  );

  return { state, reload: load, addComment, signedIn };
}
