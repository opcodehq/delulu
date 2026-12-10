import type { ChannelSendOptions } from "@delulu/core/domain/channel-message";
import type { FormattedChannelText } from "@delulu/core/domain/channel-message-format";
import type { Effect } from "effect";
import { Schema } from "effect";

/** A ready workspace media row referenced by a channel message revision. */
export interface ChannelMedia {
  readonly id: string;
  readonly url: string;
  readonly mediaType: string;
  readonly mimeType: string | null;
  readonly sizeBytes: number;
}

/** A revision resolved for delivery: parsed formatting and ordered media. */
export interface PreparedChannelMessage {
  readonly formatted: FormattedChannelText;
  readonly media: readonly ChannelMedia[];
  readonly replyToMessageId: string | null;
}

export interface ChannelDestinationTarget {
  readonly kind: "channel" | "group" | "topic";
  readonly remoteChatId: string;
  readonly remoteThreadId: string | null;
  readonly canEdit: boolean;
}

/**
 * `rejected`: the provider definitely did not apply the operation, so a retry
 * cannot duplicate it. `unknown`: it may have been applied; never repeat
 * automatically.
 */
export class ChannelDeliveryError extends Schema.TaggedError<ChannelDeliveryError>()(
  "ChannelDeliveryError",
  {
    message: Schema.String,
    outcome: Schema.Literals(["rejected", "unknown"]),
    retryAfterMs: Schema.optional(Schema.Number),
  }
) {}

/**
 * What a channel provider must implement to take part in channel-message
 * delivery. Telegram is the only implementation; Discord (bot or webhook) and
 * Slack (`chat.postMessage`, files upload v2) would add one each, together
 * with their own connect flow and a `ChannelProvider` literal. Each operation
 * is exactly one provider write so that the committed `running` intent fully
 * describes what may have happened remotely.
 */
export interface ChannelDeliveryAdapter {
  /** Destination-specific limits; an empty list means the send is eligible. */
  readonly validateSend: (message: PreparedChannelMessage) => readonly string[];
  /** Whether `next` can be applied to a message sent from `sent`. */
  readonly validateEdit: (
    sent: PreparedChannelMessage,
    next: PreparedChannelMessage,
    destination: ChannelDestinationTarget
  ) => readonly string[];
  readonly send: (input: {
    readonly credentials: string;
    readonly destination: ChannelDestinationTarget;
    readonly message: PreparedChannelMessage;
    readonly options: ChannelSendOptions;
    readonly replyToRemoteId: string | null;
  }) => Effect.Effect<
    {
      readonly remoteMessageIds: readonly string[];
      readonly remoteUrl: string | null;
    },
    ChannelDeliveryError
  >;
  readonly edit: (input: {
    readonly credentials: string;
    readonly destination: ChannelDestinationTarget;
    readonly message: PreparedChannelMessage;
    readonly remoteMessageIds: readonly string[];
    readonly options: ChannelSendOptions;
  }) => Effect.Effect<void, ChannelDeliveryError>;
}
