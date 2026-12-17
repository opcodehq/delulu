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

interface ChannelWriteInput {
  readonly credentials: string;
  readonly destination: ChannelDestinationTarget & {
    readonly accountId: string;
  };
  readonly message: PreparedChannelMessage;
  readonly options: ChannelSendOptions;
  /** Run after provider reads and immediately before the visible mutation. */
  readonly beforeWrite: Effect.Effect<void, ChannelDeliveryError>;
}

/**
 * What a channel provider must implement to take part in channel-message
 * delivery. Each operation
 * is exactly one provider write so that the committed `running` intent fully
 * describes what may have happened remotely.
 */
export interface ChannelDeliveryAdapter {
  /** Destination-specific limits; an empty list means the send is eligible. */
  readonly validateSend: (
    message: PreparedChannelMessage,
    options?: ChannelSendOptions
  ) => readonly string[];
  /** Whether `next` can be applied to a message sent from `sent`. */
  readonly validateEdit: (
    sent: PreparedChannelMessage,
    next: PreparedChannelMessage,
    destination: ChannelDestinationTarget
  ) => readonly string[];
  readonly send: (
    input: ChannelWriteInput & {
      readonly replyToRemoteId: string | null;
    }
  ) => Effect.Effect<
    {
      readonly remoteMessageIds: readonly string[];
      readonly remoteUrl: string | null;
    },
    ChannelDeliveryError
  >;
  readonly edit: (
    input: ChannelWriteInput & {
      readonly remoteMessageIds: readonly string[];
    }
  ) => Effect.Effect<void, ChannelDeliveryError>;
}
