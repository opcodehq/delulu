import type {
  ChannelConnectionView,
  ChannelDeliveryView,
  ChannelDestinationView,
  ChannelMessageView,
} from "@delulu/core/domain/channel-message";
import {
  ChannelDeliveryResolve,
  ChannelDestinationAdd,
  ChannelMessageCreate,
  ChannelMessageEdit,
  ChannelMessageSave,
  ChannelMessageSend,
  DiscordWebhookConnect,
  SlackBotConnect,
  TelegramBotConnect,
} from "@delulu/core/domain/channel-message";
import { Schema } from "effect";

const now = "2026-12-08T12:00:00.000Z";
const channelPath =
  /^\/v1\/workspaces\/(workspace_[ab])\/(channel-messages|channel-connections)(?:\/(.*))?$/;
export interface ChannelMessageFixtureConfig {
  holdChannelList?: boolean;
  channelMessages?: ChannelMessageView[];
  channelConnections?: ChannelConnectionView[];
  channelDestinations?: ChannelDestinationView[];
  channelMessagesUnavailable?: boolean;
  channelWrites?: { method: string; path: string; body: unknown }[];
}

/** Fixture API for channel messages; unmatched requests return null (unhandled). */
export function createChannelMessageFixtures(
  config: ChannelMessageFixtureConfig
) {
  const messages = [...(config.channelMessages ?? [])];
  const connections = [...(config.channelConnections ?? [])];
  const destinations = [...(config.channelDestinations ?? [])];
  const record = (method: string, path: string, body: unknown) => {
    config.channelWrites ??= [];
    config.channelWrites.push({ method, path, body });
  };
  return (
    path: string,
    method: string,
    body: unknown,
    cursor: string | null
  ): { status: number; body: unknown } | null => {
    const match = channelPath.exec(path);
    if (!match) {
      return null;
    }
    const [, workspaceId, kind, tail] = match;
    if (kind === "channel-connections") {
      if (!tail && method === "GET") {
        return {
          status: 200,
          body: {
            connections: connections.filter(
              (item) => item.workspaceId === workspaceId
            ),
            destinations,
            available: !config.channelMessagesUnavailable,
            unavailableReason: config.channelMessagesUnavailable
              ? "Channel messages are not available on this installation yet"
              : null,
          },
        };
      }
      if (tail === "telegram" && method === "POST") {
        Schema.decodeUnknownSync(TelegramBotConnect)(body);
        record(method, path, { botToken: "[redacted]" });
        const connection: ChannelConnectionView = {
          id: "connection_new",
          workspaceId: workspaceId!,
          provider: "telegram",
          name: "@launch_bot",
          connectedAt: now,
        };
        connections.push(connection);
        return { status: 200, body: connection };
      }
      if (tail === "slack" && method === "POST") {
        Schema.decodeUnknownSync(SlackBotConnect)(body);
        record(method, path, { botToken: "[redacted]" });
        const connection: ChannelConnectionView = {
          id: "slack_new",
          workspaceId: workspaceId!,
          provider: "slack",
          name: "Launch Slack",
          connectedAt: now,
        };
        connections.push(connection);
        return { status: 200, body: connection };
      }
      if (tail === "discord" && method === "POST") {
        Schema.decodeUnknownSync(DiscordWebhookConnect)(body);
        record(method, path, { webhookUrl: "[redacted]" });
        const connection: ChannelConnectionView = {
          id: "discord_new",
          workspaceId: workspaceId!,
          provider: "discord",
          name: "Launch Discord",
          connectedAt: now,
        };
        connections.push(connection);
        return { status: 200, body: connection };
      }
      const [connectionId, resource] = tail?.split("/") ?? [];
      if (resource === "destinations" && method === "POST") {
        const input = Schema.decodeUnknownSync(ChannelDestinationAdd)(body);
        record(method, path, body);
        const destination: ChannelDestinationView = {
          id: `destination_${destinations.length + 1}`,
          connectionId: connectionId!,
          provider:
            connections.find((c) => c.id === connectionId)?.provider ??
            "telegram",
          kind: input.threadId ? "topic" : "channel",
          title: input.chatId,
          remoteChatId: "-1001234567890",
          remoteThreadId: input.threadId ? String(input.threadId) : null,
          canEdit: true,
          verifiedAt: now,
        };
        destinations.push(destination);
        return { status: 200, body: destination };
      }
      return null;
    }
    if (!tail && method === "GET") {
      const visible = messages.filter(
        (item) => item.workspaceId === workspaceId
      );
      const offset = cursor === null ? 0 : Number(cursor);
      if (!Number.isInteger(offset) || offset < 0) {
        return null;
      }
      return {
        status: 200,
        body: {
          data: visible.slice(offset, offset + 100),
          nextCursor:
            visible.length > offset + 100 ? String(offset + 100) : null,
        },
      };
    }
    if (!tail && method === "POST") {
      const input = Schema.decodeUnknownSync(ChannelMessageCreate)(body);
      record(method, path, body);
      const message: ChannelMessageView = {
        id: `message_${messages.length + 1}`,
        workspaceId: workspaceId!,
        draftVersion: 1,
        draftRevisionId: crypto.randomUUID(),
        content: input.content,
        deliveries: [],
        createdAt: now,
        updatedAt: now,
      };
      messages.push(message);
      return { status: 200, body: message };
    }
    const [id, resource] = tail?.split("/") ?? [];
    const index = messages.findIndex(
      (item) => item.workspaceId === workspaceId && item.id === id
    );
    const message = messages[index];
    if (!message) {
      return null;
    }
    const parts = tail?.split("/");
    if (
      resource === "deliveries" &&
      parts?.length === 4 &&
      parts[3] === "resolve" &&
      method === "POST"
    ) {
      const delivery = message.deliveries.find(
        (item) => item.id === parts[2] && item.status === "unknown"
      );
      if (!delivery) {
        return null;
      }
      const input = Schema.decodeUnknownSync(ChannelDeliveryResolve)(body);
      const updated: ChannelDeliveryView = {
        ...delivery,
        status: input.outcome === "sent" ? "succeeded" : "failed",
        remoteMessageIds:
          input.outcome === "sent" ? [input.remoteMessageId] : [],
      };
      record(method, path, body);
      messages[index] = {
        ...message,
        deliveries: message.deliveries.map((item) =>
          item.id === delivery.id ? updated : item
        ),
      };
      return { status: 200, body: updated };
    }
    if (!resource && method === "PATCH") {
      const input = Schema.decodeUnknownSync(ChannelMessageSave)(body);
      record(method, path, body);
      const updated = {
        ...message,
        content: input.content,
        draftVersion: message.draftVersion + 1,
        draftRevisionId: crypto.randomUUID(),
      };
      messages.splice(index, 1);
      messages.unshift(updated);
      return { status: 200, body: updated };
    }
    if (
      (resource === "deliveries" || resource === "edits") &&
      method === "POST"
    ) {
      const send =
        resource === "deliveries"
          ? Schema.decodeUnknownSync(ChannelMessageSend)(body)
          : null;
      const input = send ?? Schema.decodeUnknownSync(ChannelMessageEdit)(body);
      record(method, path, body);
      const created: ChannelDeliveryView[] = input.destinationIds.map(
        (destinationId) => ({
          id: crypto.randomUUID(),
          messageId: message.id,
          destinationId,
          revisionId: message.draftRevisionId,
          revisionNumber: message.draftVersion,
          operation: resource === "deliveries" ? "send" : "edit",
          sendDeliveryId: null,
          options: send?.options ?? {},
          status: "queued",
          scheduledAt: send?.scheduledAt ?? now,
          remoteMessageIds: [],
          remoteUrl: null,
          error: null,
          updatedAt: now,
        })
      );
      messages[index] = {
        ...message,
        deliveries: [...created, ...message.deliveries],
      };
      return { status: 200, body: { data: created } };
    }
    return null;
  };
}
