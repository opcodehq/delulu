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
import type { ApiClient } from "./client.js";
import { decode, identifier } from "./command-input.js";
import type { EffectRunner } from "./effect.js";

export function channelCommands(
  client: ApiClient,
  run: EffectRunner["run"],
  workspaceId: string
) {
  const workspace = { workspaceId: identifier(workspaceId) };
  const resource = (id: string) => ({ ...workspace, id: identifier(id) });
  const delivery = (id: string, deliveryId: string) => ({
    ...resource(id),
    deliveryId: identifier(deliveryId),
  });
  const messages = client.channelMessages;
  const sites = client.channelDestinations;
  return {
    destinations: () => run(sites.list({ params: workspace })),
    connectTelegram: (input: unknown) =>
      run(
        sites.connectTelegram({
          params: workspace,
          payload: decode(TelegramBotConnect, input, "Telegram credentials"),
        })
      ),
    connectDiscord: (input: unknown) =>
      run(
        sites.connectDiscord({
          params: workspace,
          payload: decode(DiscordWebhookConnect, input, "Discord credentials"),
        })
      ),
    connectSlack: (input: unknown) =>
      run(
        sites.connectSlack({
          params: workspace,
          payload: decode(SlackBotConnect, input, "Slack credentials"),
        })
      ),
    addDestination: (id: string, input: unknown) =>
      run(
        sites.addDestination({
          params: resource(id),
          payload: decode(ChannelDestinationAdd, input, "channel destination"),
        })
      ),
    removeDestination: (destinationId: string) =>
      run(
        sites.removeDestination({
          params: { ...workspace, destinationId: identifier(destinationId) },
        })
      ),
    disconnect: (id: string) => run(sites.disconnect({ params: resource(id) })),
    list: (cursor?: string) =>
      run(
        messages.list({
          params: workspace,
          query: cursor === undefined ? {} : { cursor },
        })
      ),
    get: (id: string) => run(messages.get({ params: resource(id) })),
    create: (input: unknown) =>
      run(
        messages.create({
          params: workspace,
          payload: decode(ChannelMessageCreate, input, "channel draft"),
        })
      ),
    save: (id: string, input: unknown) =>
      run(
        messages.save({
          params: resource(id),
          payload: decode(ChannelMessageSave, input, "channel revision"),
        })
      ),
    send: (id: string, input: unknown) =>
      run(
        messages.send({
          params: resource(id),
          payload: decode(ChannelMessageSend, input, "channel send"),
        })
      ),
    edit: (id: string, input: unknown) =>
      run(
        messages.edit({
          params: resource(id),
          payload: decode(ChannelMessageEdit, input, "channel edit"),
        })
      ),
    cancel: (id: string, deliveryId: string) =>
      run(messages.cancel({ params: delivery(id, deliveryId) })),
    retry: (id: string, deliveryId: string) =>
      run(messages.retry({ params: delivery(id, deliveryId) })),
    resolve: (id: string, deliveryId: string, input: unknown) =>
      run(
        messages.resolve({
          params: delivery(id, deliveryId),
          payload: decode(ChannelDeliveryResolve, input, "channel resolution"),
        })
      ),
  };
}
