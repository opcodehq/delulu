import {
  promotionContentValues,
  type TikTokPostOptions,
  tikTokPrivacyValues,
} from "@delulu/client";
import { type Command, Option } from "commander";

export const withTikTokOptions = (command: Command) =>
  command
    .addOption(
      new Option(
        "--tiktok-privacy <audience>",
        "Choose the creator's TikTok audience (required for new TikTok targets)"
      ).choices(tikTokPrivacyValues)
    )
    .addOption(
      new Option(
        "--tiktok-promotion <type>",
        "Disclose promotion of your own brand (SELF), another brand (PAID) or BOTH"
      ).choices(promotionContentValues)
    )
    .addOption(
      new Option(
        "--tiktok-comments <boolean>",
        "Allow comments on TikTok"
      ).choices(["true", "false"])
    )
    .addOption(
      new Option("--tiktok-duet <boolean>", "Allow TikTok Duet").choices([
        "true",
        "false",
      ])
    )
    .addOption(
      new Option("--tiktok-stitch <boolean>", "Allow TikTok Stitch").choices([
        "true",
        "false",
      ])
    )
    .addOption(
      new Option(
        "--tiktok-aigc <boolean>",
        "Label AI-generated TikTok content"
      ).choices(["true", "false"])
    );

export function tiktokOptions(command: {
  tiktokPrivacy?: TikTokPostOptions["privacy"];
  tiktokPromotion?: TikTokPostOptions["promotionContent"];
  tiktokComments?: string;
  tiktokDuet?: string;
  tiktokStitch?: string;
  tiktokAigc?: string;
}): TikTokPostOptions | undefined {
  const options = {
    ...(command.tiktokPrivacy && { privacy: command.tiktokPrivacy }),
    ...(command.tiktokPromotion && {
      promotionContent: command.tiktokPromotion,
    }),
    ...(command.tiktokComments !== undefined && {
      allowComments: command.tiktokComments === "true",
    }),
    ...(command.tiktokDuet !== undefined && {
      allowDuet: command.tiktokDuet === "true",
    }),
    ...(command.tiktokStitch !== undefined && {
      allowStitch: command.tiktokStitch === "true",
    }),
    ...(command.tiktokAigc !== undefined && {
      isAigc: command.tiktokAigc === "true",
    }),
  };
  return Object.keys(options).length ? options : undefined;
}
