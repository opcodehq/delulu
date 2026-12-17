"use client";
import { parseBlueskyPost } from "@delulu/core/publishing/bluesky";
import type { BlueskySettings } from "@delulu/core/publishing/post";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useState } from "react";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspace } from "@/shell/providers/workspace";
import { useResourceAtom } from "@/shell/state/resources";
import { BlueskyPostLink } from "../../bluesky-post-link";

type Reference = BlueskySettings["reference"];

export function BlueskyReference({
  providerId,
  value,
  onChange,
}: {
  providerId: string;
  value: Reference;
  onChange: (value: Reference) => void;
}) {
  const { workspaceId } = useWorkspace();
  const { resources } = useApiClient();
  const [input, setInput] = useState("");
  const [preview, setPreview] = useState("");
  const link = input.trim().split("?")[0] ?? "";
  const valid = Boolean(parseBlueskyPost(link));
  const id = "bluesky-post-" + providerId;
  const lookup = useResourceAtom({
    ...resources.connections.blueskyPost(
      workspaceId ?? "",
      providerId,
      preview
    ),
    enabled: Boolean(workspaceId && preview && preview === link),
    retry: 0,
    suspense: false,
    throwOnError: false,
  });
  const result =
    preview && preview === link && !lookup.isError && !lookup.isFetching
      ? lookup.data
      : undefined;
  function choose(kind: "quote" | "reply") {
    if (!result) {
      return;
    }
    onChange({ kind, post: result.post, root: result.root });
    setInput("");
    setPreview("");
  }
  return (
    <div className="space-y-3 border-t pt-4">
      <Label htmlFor={id}>Bluesky post link</Label>
      <p className="text-muted-foreground text-sm" id={id + "-help"}>
        Preview a public post, then choose whether to quote it or reply. Only
        the first post in your thread will reference it directly.
      </p>
      {value && (
        <div className="space-y-2 rounded-md border p-3">
          <BlueskyPostLink value={value} />
          <Button
            className="min-h-11"
            onClick={() => onChange(undefined)}
            variant="outline"
          >
            Remove reference
          </Button>
        </div>
      )}
      <Input
        aria-describedby={id + "-help"}
        aria-invalid={Boolean(input && !valid)}
        autoComplete="off"
        id={id}
        maxLength={1500}
        onChange={(event) => {
          setInput(event.currentTarget.value);
          setPreview("");
        }}
        placeholder="https://bsky.app/profile/…/post/…"
        value={input}
      />
      {input && !valid && (
        <p className="text-sm" role="alert">
          Enter a Bluesky post link or AT URI.
        </p>
      )}
      <Button
        className="min-h-11"
        disabled={!(valid && workspaceId) || lookup.isFetching}
        onClick={() => (preview === link ? lookup.refetch() : setPreview(link))}
        variant="outline"
      >
        {lookup.isFetching
          ? "Loading post…"
          : preview
            ? "Refresh preview"
            : "Preview Bluesky post"}
      </Button>
      {preview && lookup.isError && (
        <p className="text-sm" role="alert">
          Couldn’t load this public post. Check the link and try again.
        </p>
      )}
      {result && (
        <div className="space-y-3 rounded-md border p-3">
          <p className="break-all font-medium text-sm">@{result.handle}</p>
          <p className="whitespace-pre-wrap break-words text-sm">
            {result.text || "Post without text"}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11" onClick={() => choose("quote")}>
              Quote post
            </Button>
            <Button
              className="min-h-11"
              onClick={() => choose("reply")}
              variant="outline"
            >
              Reply to post
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
