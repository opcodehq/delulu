"use client";

import { DEFAULT_THREADS_SETTINGS } from "@delulu/core/publishing/constants/settings";
import type { ThreadsSettings } from "@delulu/core/publishing/post";
import {
  threadsPreviewIssue,
  threadsReplyChoices,
  threadsReplyLabels,
  threadsTopicIssue,
} from "@delulu/core/publishing/threads";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useStore } from "@/features/publishing/store";

export function ThreadsSettingsDisplay({
  providerId,
  hasMedia,
}: {
  providerId: string;
  hasMedia: boolean;
}) {
  const stored = useStore((state) => state.providerSettings[providerId]);
  const set = useStore((state) => state.setProviderSettings);
  const settings =
    stored?.type === "THREADS" ? stored.settings : DEFAULT_THREADS_SETTINGS;
  function update(patch: Partial<ThreadsSettings>) {
    set(providerId, {
      socialProviderId: providerId,
      type: "THREADS",
      settings: { ...settings, ...patch },
    });
  }
  const topic = threadsTopicIssue(settings.topicTag);
  const preview = threadsPreviewIssue(settings.previewLink, hasMedia);
  const id = "threads-" + providerId;
  return (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <Label htmlFor={id + "-reply"}>Who can reply</Label>
        <select
          className="min-h-11 rounded-md border bg-background px-3"
          id={id + "-reply"}
          onChange={(event) => {
            const replyControl = threadsReplyChoices.find(
              (choice) => choice === event.currentTarget.value
            );
            if (replyControl) {
              update({ replyControl });
            }
          }}
          value={settings.replyControl}
        >
          {threadsReplyChoices.map((choice) => (
            <option key={choice} value={choice}>
              {threadsReplyLabels[choice]}
            </option>
          ))}
        </select>
        <p className="text-muted-foreground text-sm">
          Applies to every post in this thread.
        </p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={id + "-topic"}>Topic for first post</Label>
        <Input
          aria-describedby={id + "-topic-hint"}
          aria-invalid={Boolean(topic)}
          id={id + "-topic"}
          onChange={(event) =>
            update({ topicTag: event.currentTarget.value || undefined })
          }
          value={settings.topicTag ?? ""}
        />
        <p
          className="text-muted-foreground text-sm"
          id={id + "-topic-hint"}
          role={topic ? "alert" : undefined}
        >
          {topic ?? "Optional. Up to 50 characters."}
        </p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={id + "-link"}>Preview link for first post</Label>
        <Input
          aria-describedby={id + "-link-hint"}
          aria-invalid={Boolean(preview)}
          id={id + "-link"}
          onChange={(event) =>
            update({ previewLink: event.currentTarget.value || undefined })
          }
          placeholder="https://example.com"
          value={settings.previewLink ?? ""}
        />
        <p
          className="text-muted-foreground text-sm"
          id={id + "-link-hint"}
          role={preview ? "alert" : undefined}
        >
          {preview ??
            "Text only. Leave blank to use the first link in the post. A Threads post link creates a quote."}
        </p>
      </div>
    </div>
  );
}
