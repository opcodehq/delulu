import type { YouTubePostOptions } from "@delulu/client";
import { type Command, Option } from "commander";
import { CliError } from "./cli-error.js";

export const withVideoOptions = (command: Command) =>
  command
    .option(
      "--youtube-category <country:id>",
      "Choose a YouTube category, e.g. US:27, or default to clear"
    )
    .addOption(
      new Option(
        "--youtube-made-for-kids <boolean>",
        "Set the YouTube audience declaration"
      ).choices(["true", "false"])
    )
    .addOption(
      new Option(
        "--youtube-synthetic-media <boolean>",
        "Set the YouTube synthetic media disclosure"
      ).choices(["true", "false"])
    );

export function youtubeOptions(command: {
  youtubeCategory?: string;
  youtubeMadeForKids?: string;
  youtubeSyntheticMedia?: string;
}): YouTubePostOptions | undefined {
  const {
    youtubeCategory: category,
    youtubeMadeForKids: kids,
    youtubeSyntheticMedia: synthetic,
  } = command;
  if (category === undefined && kids === undefined && synthetic === undefined) {
    return;
  }
  const [regionCode, id, ...extra] = category?.split(":") ?? [];
  if (
    category !== undefined &&
    category !== "default" &&
    (!(regionCode && id) || extra.length)
  ) {
    throw new CliError({
      code: "INVALID_YOUTUBE_CATEGORY",
      message: "Use --youtube-category US:27 or --youtube-category default",
      exitCode: 2,
    });
  }
  return {
    ...(kids === undefined ? {} : { madeForKids: kids === "true" }),
    ...(synthetic === undefined
      ? {}
      : { containsSyntheticMedia: synthetic === "true" }),
    ...(category === undefined
      ? {}
      : {
          category:
            category === "default"
              ? null
              : { regionCode: regionCode!.toUpperCase(), id: id! },
        }),
  };
}
