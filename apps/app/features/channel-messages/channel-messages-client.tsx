"use client";

import { runEffect, workspaceKeys } from "@delulu/client";
import type {
  ChannelConnectionView,
  ChannelDeliveryView,
  ChannelDestinationView,
  ChannelMessageView,
} from "@delulu/core/domain/channel-message";
import { formatChannelText } from "@delulu/core/domain/channel-message-format";
import type { ChannelMessageContent } from "@delulu/core/domain/content";
import { Button } from "@delulu/design-system/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@delulu/design-system/components/ui/card";
import { Input } from "@delulu/design-system/components/ui/input";
import { Textarea } from "@delulu/design-system/components/ui/textarea";
import { useId, useRef, useState } from "react";
import { PageShell } from "@/shell/navigation/page-shell";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspaceSelection } from "@/shell/providers/workspace";
import { useResourceAtom, useResourceRegistry } from "@/shell/state/resources";
import { usePermissions } from "@/shell/use-permissions";

type Content = typeof ChannelMessageContent.Type;
interface MediaItem {
  id: string;
  url: string;
  mediaType: string;
}

const errorMessage = (cause: unknown) =>
  cause instanceof Error
    ? cause.message
    : "The request failed. Please try again.";
const selectClass =
  "min-h-11 w-full rounded-md border bg-background px-3 text-sm";
const checkClass = "flex min-h-11 items-center gap-3 text-sm";
const statusLabels: Record<ChannelDeliveryView["status"], string> = {
  queued: "Scheduled",
  running: "Sending",
  succeeded: "Sent",
  failed: "Failed, nothing was sent",
  unknown: "Outcome unknown",
  cancelled: "Cancelled",
};
const emptyContent: Content = { text: "", format: "markdown", media: [] };

export function ChannelMessagesClient() {
  const { workspaceId } = useWorkspaceSelection();
  return (
    <PageShell
      description="Send saved revisions to Slack and Discord channels and Telegram channels, groups and topics."
      page="Channel messages"
      pages={["Publishing"]}
    >
      {workspaceId ? (
        <WorkspaceChannelMessages key={workspaceId} workspaceId={workspaceId} />
      ) : (
        <output>Select a workspace to view channel messages.</output>
      )}
    </PageShell>
  );
}

function WorkspaceChannelMessages({ workspaceId }: { workspaceId: string }) {
  const { client, resources } = useApiClient();
  const registry = useResourceRegistry();
  const permissions = usePermissions();
  const [pages, setPages] = useState<string[]>([]);
  const [savedMessage, setSavedMessage] = useState<ChannelMessageView>();
  const messages = useResourceAtom({
    ...resources.channelMessages.list(workspaceId, pages.at(-1)),
    suspense: false,
    throwOnError: false,
    retry: 0,
    refetchInterval: 10_000,
  });
  const destinations = useResourceAtom({
    ...resources.channelDestinations.list(workspaceId),
    enabled: permissions.canViewAccounts,
    suspense: false,
    throwOnError: false,
    retry: 0,
  });
  const media = useResourceAtom({
    ...resources.media.list(workspaceId),
    suspense: false,
    throwOnError: false,
    retry: 0,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [remoteIds, setRemoteIds] = useState<Record<string, string>>({});
  const refresh = () =>
    registry.invalidateResources({
      queryKey: workspaceKeys.resource(workspaceId, "channel-messages"),
    });
  const perform = async (action: () => Promise<unknown>) => {
    setError(null);
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const page = messages.data?.data ?? [];
  const current = page.find((item) => item.id === selectedId);
  // The mutation response is authoritative while an older list is still cached.
  const pendingSave =
    savedMessage &&
    savedMessage.id === selectedId &&
    (!current || current.draftVersion < savedMessage.draftVersion)
      ? savedMessage
      : undefined;
  const selected = pendingSave ?? current;
  const all = pendingSave
    ? [pendingSave, ...page.filter((row) => row.id !== pendingSave.id)]
    : page;
  const next = messages.data?.nextCursor;
  const changePage = (stack: string[]) => {
    setSelectedId(null);
    setSavedMessage(undefined);
    setIsNew(false);
    setPages(stack);
  };
  const available = destinations.data?.available ?? false;
  const destinationList = destinations.data?.destinations ?? [];
  const titleOf = (id: string) =>
    destinationList.find((destination) => destination.id === id)?.title ??
    "Removed destination";
  const readyMedia: MediaItem[] =
    media.data?.data.filter((item) => item.status === "ready") ?? [];
  const deliveryAction = (
    delivery: ChannelDeliveryView,
    action: "cancel" | "retry"
  ) =>
    perform(() =>
      runEffect(
        client.channelMessages[action]({
          params: {
            workspaceId,
            id: delivery.messageId,
            deliveryId: delivery.id,
          },
        })
      )
    );
  const resolve = (
    delivery: ChannelDeliveryView,
    payload:
      | { outcome: "sent"; remoteMessageId: string }
      | { outcome: "not_sent" }
  ) =>
    perform(async () => {
      await runEffect(
        client.channelMessages.resolve({
          params: {
            workspaceId,
            id: delivery.messageId,
            deliveryId: delivery.id,
          },
          payload,
        })
      );
      setRemoteIds((current) => {
        const remaining = { ...current };
        delete remaining[delivery.id];
        return remaining;
      });
    });
  return (
    <div className="space-y-6">
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      {destinations.data?.unavailableReason && (
        <p className="text-muted-foreground">
          {destinations.data.unavailableReason}
        </p>
      )}
      {messages.error ? (
        <div role="alert">
          <p>Could not load channel messages.</p>
          <Button
            className="min-h-11"
            onClick={() => messages.refetch()}
            variant="outline"
          >
            Retry messages
          </Button>
        </div>
      ) : messages.isPending ? (
        <output>Loading channel messages…</output>
      ) : (
        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="font-medium text-sm">Message</span>
            <select
              aria-label="Message"
              className={selectClass}
              onChange={(event) => {
                setSelectedId(event.target.value || null);
                setIsNew(false);
              }}
              value={selectedId ?? ""}
            >
              <option value="">Choose a message</option>
              {all.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.content.text.slice(0, 80) || "Attachment-only message"}
                </option>
              ))}
            </select>
          </label>
          {all.length === 0 && (
            <p>
              {pages.length ? "No older messages." : "No channel messages yet."}
            </p>
          )}
          {(pages.length > 0 || next) && (
            <nav aria-label="Message pages" className="flex flex-wrap gap-2">
              {pages.length > 0 && (
                <Button
                  className="min-h-11"
                  onClick={() => changePage(pages.slice(0, -1))}
                  variant="outline"
                >
                  Newer messages
                </Button>
              )}
              {next && (
                <Button
                  className="min-h-11"
                  onClick={() => changePage([...pages, next])}
                  variant="outline"
                >
                  Older messages
                </Button>
              )}
            </nav>
          )}
          {permissions.canCreate && (
            <Button
              className="min-h-11"
              disabled={!available}
              onClick={() => {
                setSelectedId(null);
                setIsNew(true);
              }}
              variant="outline"
            >
              New channel message
            </Button>
          )}
        </div>
      )}
      {(isNew || selected) && permissions.canCreate && (
        <MessageEditor
          destinations={destinationList}
          key={selected ? `${selected.id}:${selected.draftVersion}` : "new"}
          media={readyMedia}
          message={selected}
          messages={all}
          onSaved={async (saved) => {
            setSavedMessage(saved);
            setSelectedId(saved.id);
            setIsNew(false);
            setPages([]);
            await refresh();
          }}
          workspaceId={workspaceId}
        />
      )}
      {selected && (
        <Card>
          <CardHeader>
            <CardTitle>Delivery history</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {selected.deliveries.length === 0 && (
              <p>
                Nothing sent yet. Saving a draft does not change any channel.
              </p>
            )}
            {selected.deliveries.map((delivery) => (
              <div
                className="space-y-2 rounded-md border p-3"
                key={delivery.id}
              >
                <p>
                  {titleOf(delivery.destinationId)} ·{" "}
                  {delivery.operation === "edit" ? "Edit" : "Send"} · revision{" "}
                  {delivery.revisionNumber} · {statusLabels[delivery.status]}
                </p>
                <p className="text-muted-foreground text-sm">
                  {new Date(delivery.scheduledAt).toLocaleString()}
                </p>
                {delivery.status === "succeeded" &&
                  delivery.remoteMessageIds.length > 0 && (
                    <div className="text-sm">
                      <p className="text-muted-foreground">Provider IDs</p>
                      <ol
                        aria-label="Provider IDs"
                        className="list-inside list-disc"
                      >
                        {delivery.remoteMessageIds.map((id) => (
                          <li key={id}>
                            <code className="select-all break-all">{id}</code>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                {delivery.remoteUrl && (
                  <a
                    className="inline-flex min-h-11 items-center underline"
                    href={delivery.remoteUrl}
                    rel="noreferrer"
                    target="_blank"
                  >
                    Open sent message
                  </a>
                )}
                {delivery.error && <output>{delivery.error}</output>}
                {permissions.canPublish && (
                  <div className="flex flex-wrap gap-2">
                    {delivery.status === "queued" && (
                      <Button
                        className="min-h-11"
                        disabled={busy}
                        onClick={() => deliveryAction(delivery, "cancel")}
                        variant="outline"
                      >
                        Cancel delivery
                      </Button>
                    )}
                    {delivery.status === "failed" && (
                      <Button
                        className="min-h-11"
                        disabled={busy}
                        onClick={() => deliveryAction(delivery, "retry")}
                        variant="outline"
                      >
                        Retry delivery
                      </Button>
                    )}
                    {delivery.status === "unknown" && (
                      <div className="space-y-2">
                        {delivery.selectedContent && (
                          <div className="space-y-1 rounded-md bg-muted p-3 text-sm [overflow-wrap:anywhere]">
                            <p className="font-medium">
                              Selected revision {delivery.revisionNumber} ·{" "}
                              {delivery.selectedContent.format === "markdown"
                                ? "Markdown"
                                : "Plain text"}
                            </p>
                            <p className="whitespace-pre-wrap">
                              {delivery.selectedContent.text}
                            </p>
                            {delivery.selectedContent.replyToMessageId && (
                              <p>
                                Reply to{" "}
                                {delivery.selectedContent.replyToMessageId}
                              </p>
                            )}
                            {delivery.selectedContent.media.map(
                              (ref, index) => {
                                const file = readyMedia.find(
                                  (item) => item.id === ref.id
                                );
                                return (
                                  <p key={ref.id}>
                                    Attachment {index + 1} ·{" "}
                                    {file?.url.split("/").at(-1)} {ref.id}
                                  </p>
                                );
                              }
                            )}
                          </div>
                        )}
                        <p>
                          Check the destination. This will not be sent again
                          automatically.
                        </p>
                        {delivery.operation === "send" &&
                          delivery.remoteMessageIds.length === 0 && (
                            <label
                              className="block space-y-1"
                              htmlFor={`${delivery.id}-remote`}
                            >
                              <span className="text-sm">
                                Message ID or Slack timestamp
                              </span>
                              <Input
                                id={`${delivery.id}-remote`}
                                inputMode="decimal"
                                onChange={(event) =>
                                  setRemoteIds({
                                    ...remoteIds,
                                    [delivery.id]: event.target.value.trim(),
                                  })
                                }
                                value={remoteIds[delivery.id] ?? ""}
                              />
                            </label>
                          )}
                        <div className="flex flex-wrap gap-2">
                          <Button
                            className="min-h-11"
                            disabled={
                              busy ||
                              (delivery.remoteMessageIds.length === 0 &&
                                !remoteIds[delivery.id])
                            }
                            onClick={() =>
                              resolve(delivery, {
                                outcome: "sent",
                                remoteMessageId:
                                  delivery.remoteMessageIds[0] ??
                                  remoteIds[delivery.id] ??
                                  "",
                              })
                            }
                            variant="outline"
                          >
                            It was applied
                          </Button>
                          <Button
                            className="min-h-11"
                            disabled={busy}
                            onClick={() =>
                              resolve(delivery, { outcome: "not_sent" })
                            }
                            variant="outline"
                          >
                            It was not applied
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      {permissions.canViewAccounts && destinations.data && (
        <ChannelDestinations
          available={available}
          canManage={permissions.canManageSocials}
          data={destinations.data}
          workspaceId={workspaceId}
        />
      )}
    </div>
  );
}

function MessageEditor({
  message,
  messages,
  destinations,
  media,
  workspaceId,
  onSaved,
}: {
  message?: ChannelMessageView;
  messages: readonly ChannelMessageView[];
  destinations: readonly ChannelDestinationView[];
  media: readonly MediaItem[];
  workspaceId: string;
  onSaved: (message: ChannelMessageView) => Promise<void>;
}) {
  const { client } = useApiClient();
  const registry = useResourceRegistry();
  const { canPublish } = usePermissions();
  const prefix = useId();
  const [content, setContent] = useState<Content>(
    message?.content ?? emptyContent
  );
  const [selected, setSelected] = useState<string[]>([]);
  const [disableLinkPreview, setDisableLinkPreview] = useState(false);
  const [silent, setSilent] = useState(false);
  const [schedule, setSchedule] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const creationKey = useRef(crypto.randomUUID());
  const commandKey = useRef(crypto.randomUUID());
  const dirty = JSON.stringify(content) !== JSON.stringify(message?.content);
  const plainLength = formatChannelText(content.text, content.format).text
    .length;
  const limit = content.media.length > 0 ? 1024 : 4096;
  const sentTo = new Set(
    message?.deliveries
      .filter(
        (delivery) =>
          delivery.operation === "send" &&
          delivery.status !== "failed" &&
          delivery.status !== "cancelled"
      )
      .map((delivery) => delivery.destinationId) ?? []
  );
  const confirmed = new Set(
    message?.deliveries
      .filter(
        (delivery) =>
          delivery.operation === "send" && delivery.status === "succeeded"
      )
      .map((delivery) => delivery.destinationId) ?? []
  );
  const toggle = (id: string, on: boolean) => {
    setSelected((current) =>
      on ? [...current, id] : current.filter((item) => item !== id)
    );
    commandKey.current = crypto.randomUUID();
  };
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      commandKey.current = crypto.randomUUID();
      setSelected([]);
      await registry.invalidateResources({
        queryKey: workspaceKeys.resource(workspaceId, "channel-messages"),
      });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const saved = await runEffect(
        message
          ? client.channelMessages.save({
              params: { workspaceId, id: message.id },
              payload: { expectedVersion: message.draftVersion, content },
            })
          : client.channelMessages.create({
              params: { workspaceId },
              payload: { content, idempotencyKey: creationKey.current },
            })
      );
      await onSaved(saved);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const send = () =>
    run(() =>
      runEffect(
        client.channelMessages.send({
          params: { workspaceId, id: message!.id },
          payload: {
            expectedVersion: message!.draftVersion,
            destinationIds: selected,
            options: { disableLinkPreview, silent },
            ...(schedule
              ? { scheduledAt: new Date(schedule).toISOString() }
              : {}),
            idempotencyKey: commandKey.current,
          },
        })
      )
    );
  const applyEdit = () =>
    run(() =>
      runEffect(
        client.channelMessages.edit({
          params: { workspaceId, id: message!.id },
          payload: {
            expectedVersion: message!.draftVersion,
            destinationIds: selected,
            idempotencyKey: commandKey.current,
          },
        })
      )
    );
  const sendable =
    selected.length > 0 && selected.every((id) => !sentTo.has(id));
  const editable =
    selected.length > 0 && selected.every((id) => confirmed.has(id));
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {message
            ? `Draft revision ${message.draftVersion}`
            : "New channel message"}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {error && <p role="alert">{error}</p>}
        <form className="space-y-4" onSubmit={save}>
          <fieldset className="space-y-4" disabled={busy}>
            <label className="block space-y-1" htmlFor={`${prefix}-text`}>
              <span className="font-medium text-sm">Message text</span>
              <Textarea
                id={`${prefix}-text`}
                maxLength={40_000}
                onChange={(event) =>
                  setContent({ ...content, text: event.target.value })
                }
                rows={6}
                value={content.text}
              />
            </label>
            <p
              className={
                plainLength > limit
                  ? "text-destructive text-sm"
                  : "text-muted-foreground text-sm"
              }
            >
              {plainLength} / {limit} characters on Telegram
              {content.media.length > 0 ? " (caption)" : ""}
            </p>
            <label className="block space-y-1">
              <span className="text-sm">Formatting</span>
              <select
                aria-label="Formatting"
                className={selectClass}
                onChange={(event) =>
                  setContent({
                    ...content,
                    format: event.target.value as Content["format"],
                  })
                }
                value={content.format}
              >
                <option value="markdown">
                  Markdown (**bold**, _italic_, `code`, [link](https://…))
                </option>
                <option value="plain_text">Plain text</option>
              </select>
            </label>
            {media.length > 0 && (
              <fieldset className="space-y-1">
                <legend className="text-sm">Attachments (up to 10)</legend>
                {media.map((item) => {
                  const position = content.media.findIndex(
                    (ref) => ref.id === item.id
                  );
                  return (
                    <label className={checkClass} key={item.id}>
                      <input
                        checked={position !== -1}
                        className="size-5"
                        disabled={position === -1 && content.media.length >= 10}
                        onChange={(event) =>
                          setContent({
                            ...content,
                            media: event.target.checked
                              ? [
                                  ...content.media,
                                  {
                                    id: item.id as Content["media"][number]["id"],
                                  },
                                ]
                              : content.media.filter(
                                  (ref) => ref.id !== item.id
                                ),
                          })
                        }
                        type="checkbox"
                      />
                      <span>
                        {position === -1 ? "" : `${position + 1}. `}
                        {item.mediaType} · {item.url.split("/").at(-1)}
                      </span>
                    </label>
                  );
                })}
              </fieldset>
            )}
            <label className="block space-y-1">
              <span className="text-sm">Reply to (optional)</span>
              <select
                aria-label="Reply to"
                className={selectClass}
                onChange={(event) => {
                  const { replyToMessageId: _omit, ...rest } = content;
                  setContent(
                    event.target.value
                      ? { ...rest, replyToMessageId: event.target.value }
                      : rest
                  );
                }}
                value={content.replyToMessageId ?? ""}
              >
                <option value="">No reply</option>
                {content.replyToMessageId &&
                  !messages.some(
                    (item) => item.id === content.replyToMessageId
                  ) && (
                    <option value={content.replyToMessageId}>
                      Saved reply · {content.replyToMessageId}
                    </option>
                  )}
                {messages
                  .filter((item) => item.id !== message?.id)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.content.text.slice(0, 80) ||
                        "Attachment-only message"}
                    </option>
                  ))}
              </select>
            </label>
            <Button
              className="min-h-11"
              disabled={
                !(dirty && (content.text.trim() || content.media.length > 0))
              }
              type="submit"
            >
              {busy ? "Saving…" : "Save message"}
            </Button>
          </fieldset>
        </form>
        <p className="text-muted-foreground text-sm">
          Saving creates a new draft revision. Scheduled and sent messages stay
          unchanged until you send or apply an edit.
        </p>
        {message && canPublish && (
          <fieldset className="space-y-3 rounded-md border p-4" disabled={busy}>
            <legend className="px-1 font-medium text-sm">
              Send or edit the saved revision
            </legend>
            {destinations.length === 0 && (
              <p>Connect a channel and add a destination first.</p>
            )}
            {destinations.map((destination) => (
              <label className={checkClass} key={destination.id}>
                <input
                  checked={selected.includes(destination.id)}
                  className="size-5"
                  onChange={(event) =>
                    toggle(destination.id, event.target.checked)
                  }
                  type="checkbox"
                />
                <span>
                  {destination.title} · {destination.kind}
                  {confirmed.has(destination.id)
                    ? " · sent"
                    : sentTo.has(destination.id)
                      ? " · in progress"
                      : ""}
                </span>
              </label>
            ))}
            <label className={checkClass}>
              <input
                checked={disableLinkPreview}
                className="size-5"
                onChange={(event) => {
                  setDisableLinkPreview(event.target.checked);
                  commandKey.current = crypto.randomUUID();
                }}
                type="checkbox"
              />
              <span>Disable link preview</span>
            </label>
            <label className={checkClass}>
              <input
                checked={silent}
                className="size-5"
                onChange={(event) => {
                  setSilent(event.target.checked);
                  commandKey.current = crypto.randomUUID();
                }}
                type="checkbox"
              />
              <span>Send silently (no notification)</span>
            </label>
            <label className="block space-y-1" htmlFor={`${prefix}-schedule`}>
              <span className="text-sm">Schedule (optional)</span>
              <Input
                id={`${prefix}-schedule`}
                onChange={(event) => {
                  setSchedule(event.target.value);
                  commandKey.current = crypto.randomUUID();
                }}
                type="datetime-local"
                value={schedule}
              />
            </label>
            {dirty && <p>Save your changes before sending.</p>}
            <div className="flex flex-wrap gap-2">
              <Button
                className="min-h-11"
                disabled={dirty || !sendable}
                onClick={send}
                type="button"
              >
                {schedule ? "Schedule message" : "Send message"}
              </Button>
              <Button
                className="min-h-11"
                disabled={dirty || !editable}
                onClick={applyEdit}
                type="button"
                variant="outline"
              >
                Apply edit to sent messages
              </Button>
            </div>
          </fieldset>
        )}
      </CardContent>
    </Card>
  );
}

function ChannelDestinations({
  workspaceId,
  data,
  available,
  canManage,
}: {
  workspaceId: string;
  data: {
    connections: readonly ChannelConnectionView[];
    destinations: readonly ChannelDestinationView[];
  };
  available: boolean;
  canManage: boolean;
}) {
  const { client } = useApiClient();
  const registry = useResourceRegistry();
  const prefix = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await registry.invalidateResources({
        queryKey: workspaceKeys.resource(workspaceId, "channel-connections"),
      });
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const submit =
    (action: (data: FormData) => Promise<unknown>) =>
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const form = event.currentTarget;
      if (await run(() => action(new FormData(form)))) {
        form.reset();
      }
    };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Channel destinations</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <p role="alert">{error}</p>}
        {data.destinations.length === 0 && <p>No destinations yet.</p>}
        {data.destinations.map((destination) => (
          <div
            className="flex flex-wrap items-center justify-between gap-3"
            key={destination.id}
          >
            <p>
              {destination.title} · {destination.kind}
              {destination.remoteThreadId
                ? ` · topic ${destination.remoteThreadId}`
                : ""}
            </p>
            {canManage && (
              <Button
                className="min-h-11"
                disabled={busy}
                onClick={() =>
                  run(() =>
                    runEffect(
                      client.channelDestinations.removeDestination({
                        params: { workspaceId, destinationId: destination.id },
                      })
                    )
                  )
                }
                variant="outline"
              >
                Remove {destination.title}
              </Button>
            )}
          </div>
        ))}
        {data.connections.map((connection) => (
          <div className="space-y-3 rounded-md border p-4" key={connection.id}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p>
                {connection.provider === "slack"
                  ? "Slack workspace"
                  : connection.provider === "discord"
                    ? "Discord webhook"
                    : "Bot"}{" "}
                {connection.name}
              </p>
              {canManage && (
                <Button
                  className="min-h-11"
                  disabled={busy}
                  onClick={() =>
                    run(() =>
                      runEffect(
                        client.channelDestinations.disconnect({
                          params: { workspaceId, id: connection.id },
                        })
                      )
                    )
                  }
                  variant="outline"
                >
                  Disconnect {connection.name}
                </Button>
              )}
            </div>
            {canManage && available && (
              <form
                className="space-y-3"
                onSubmit={submit((form) => {
                  const thread = String(form.get("threadId") ?? "").trim();
                  return runEffect(
                    client.channelDestinations.addDestination({
                      params: { workspaceId, id: connection.id },
                      payload: {
                        chatId: String(form.get("chatId")).trim(),
                        ...(thread ? { threadId: Number(thread) } : {}),
                      },
                    })
                  );
                })}
              >
                <fieldset className="space-y-3" disabled={busy}>
                  <label
                    className="block space-y-1"
                    htmlFor={`${prefix}-${connection.id}-chat`}
                  >
                    <span className="text-sm">
                      {connection.provider === "discord"
                        ? "Discord channel ID"
                        : connection.provider === "slack"
                          ? "Slack channel ID"
                          : "Channel or group (@username or numeric ID)"}
                    </span>
                    <Input
                      id={`${prefix}-${connection.id}-chat`}
                      name="chatId"
                      required
                    />
                  </label>
                  {connection.provider === "slack" ? (
                    <p className="text-muted-foreground text-sm">
                      Invite the app to the channel first. Copy its ID from
                      channel details.
                    </p>
                  ) : connection.provider === "discord" ? (
                    <p className="text-muted-foreground text-sm">
                      Use the channel assigned to this webhook. In Discord,
                      enable Developer Mode and copy the channel ID.
                    </p>
                  ) : (
                    <>
                      <label
                        className="block space-y-1"
                        htmlFor={`${prefix}-${connection.id}-thread`}
                      >
                        <span className="text-sm">Topic ID (optional)</span>
                        <Input
                          id={`${prefix}-${connection.id}-thread`}
                          inputMode="numeric"
                          name="threadId"
                        />
                      </label>
                      <p className="text-muted-foreground text-sm">
                        Add the bot to the chat first. In channels it must be an
                        administrator allowed to post messages.
                      </p>
                    </>
                  )}
                  <Button className="min-h-11" type="submit">
                    Add destination
                  </Button>
                </fieldset>
              </form>
            )}
          </div>
        ))}
        {canManage && available && (
          <form
            className="space-y-3"
            onSubmit={submit((form) =>
              runEffect(
                client.channelDestinations.connectTelegram({
                  params: { workspaceId },
                  payload: { botToken: String(form.get("botToken")).trim() },
                })
              )
            )}
          >
            <fieldset
              className="space-y-3 rounded-md border p-4"
              disabled={busy}
            >
              <legend className="px-1 text-sm">Connect a Telegram bot</legend>
              <label className="block space-y-1" htmlFor={`${prefix}-token`}>
                <span className="text-sm">Bot token from BotFather</span>
                <Input
                  autoComplete="off"
                  id={`${prefix}-token`}
                  name="botToken"
                  required
                  type="password"
                />
              </label>
              <Button className="min-h-11" type="submit">
                Connect bot
              </Button>
            </fieldset>
          </form>
        )}
        {canManage && available && (
          <form
            onSubmit={submit((form) =>
              runEffect(
                client.channelDestinations.connectDiscord({
                  params: { workspaceId },
                  payload: {
                    webhookUrl: String(form.get("webhookUrl")).trim(),
                  },
                })
              )
            )}
          >
            <fieldset
              className="space-y-3 rounded-md border p-4"
              disabled={busy}
            >
              <legend className="px-1 text-sm">
                Connect a Discord channel
              </legend>
              <label className="block space-y-1" htmlFor={prefix + "-webhook"}>
                <span className="text-sm">Discord webhook URL</span>
                <Input
                  autoComplete="off"
                  id={prefix + "-webhook"}
                  name="webhookUrl"
                  required
                  type="password"
                />
              </label>
              <p className="text-muted-foreground text-sm">
                Create an incoming webhook in Discord channel settings under
                Integrations. Messages can contain up to 2,000 formatted
                characters and 10 MiB of files. Mentions are disabled.
              </p>
              <Button className="min-h-11" type="submit">
                Connect webhook
              </Button>
            </fieldset>
          </form>
        )}
        {canManage && available && (
          <form
            onSubmit={submit((form) =>
              runEffect(
                client.channelDestinations.connectSlack({
                  params: { workspaceId },
                  payload: {
                    botToken: String(form.get("botToken")).trim(),
                  },
                })
              )
            )}
          >
            <fieldset
              className="space-y-3 rounded-md border p-4"
              disabled={busy}
            >
              <legend className="px-1 text-sm">
                Connect a Slack workspace
              </legend>
              <label className="block space-y-1" htmlFor={prefix + "-slack"}>
                <span className="text-sm">Slack bot token</span>
                <Input
                  autoComplete="off"
                  id={prefix + "-slack"}
                  name="botToken"
                  required
                  type="password"
                />
              </label>
              <p className="text-muted-foreground text-sm">
                Install your app with chat:write and channels:read. Add
                groups:read for private channels and files:write for uploads.
                Slack does not support silent delivery.
              </p>
              <Button className="min-h-11" type="submit">
                Connect Slack
              </Button>
            </fieldset>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
