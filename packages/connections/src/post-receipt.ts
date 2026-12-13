import { GOOGLE_BUSINESS_TOPIC_TYPES } from "@delulu/core/publishing/google-business";
import {
  isLinkedInPage,
  linkedInAudienceIssue,
} from "@delulu/core/publishing/linkedin";
import { Effect, Schema } from "effect";
import { z } from "zod";
import { LocalPostName } from "./platforms/google-business/checkpoint";
import type { PublishContext } from "./types";

export const linkedInPostId = z
  .string()
  .regex(/^urn:li:(?:share|ugcPost):[0-9]{1,20}$/);
export const castHash = z.string().regex(/^0x[0-9a-f]{40}$/i);
const id = z.string().regex(/^\S+$/);
const binding = { postId: id, connectionId: id, profileId: id };
const confirmed = z.discriminatedUnion("platform", [
  z.strictObject({
    ...binding,
    platform: z.literal("LINKEDIN"),
    remoteId: linkedInPostId,
    organization: z.boolean(),
    visibility: z.enum(["PUBLIC", "CONNECTIONS"]),
  }),
  z.strictObject({
    ...binding,
    platform: z.literal("FARCASTER"),
    remoteId: castHash,
    channelId: z.string().nullable(),
  }),
  z.strictObject({
    ...binding,
    platform: z.literal("GOOGLE_BUSINESS"),
    remoteId: z.string().refine(Schema.is(LocalPostName)),
    topicType: z.enum(GOOGLE_BUSINESS_TOPIC_TYPES),
    searchUrl: z.string(),
  }),
]);
type Receipt = z.infer<typeof confirmed>;

function googlePostLink(raw: string) {
  const fallback = "https://business.google.com/";
  try {
    const url = new URL(raw);
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      (url.hostname === "google.com" || url.hostname.endsWith(".google.com"))
      ? url.href
      : fallback;
  } catch {
    return fallback;
  }
}

function publication(receipt: Receipt) {
  const platformPostId = receipt.remoteId;
  switch (receipt.platform) {
    case "LINKEDIN":
      return {
        platformPostId,
        platformPostUrl:
          "https://www.linkedin.com/feed/update/" + platformPostId,
      };
    case "FARCASTER":
      return {
        platformPostId,
        platformPostUrl:
          "https://farcaster.xyz/~/conversations/" + platformPostId,
      };
    default:
      return {
        platformPostId,
        platformPostUrl: googlePostLink(receipt.searchUrl),
      };
  }
}

// Called only after the publisher has verified a final provider response.
// If this write fails the worker still has its fenced executionOutcome write.
export function recordPublication(ctx: PublishContext, receipt: Receipt) {
  const persist = ctx.persistProviderState;
  const result = publication(receipt);
  if (!persist) {
    return Effect.succeed(result);
  }
  const state =
    receipt.platform === "GOOGLE_BUSINESS"
      ? { ...receipt, searchUrl: result.platformPostUrl }
      : receipt;
  return Effect.tryPromise(() => persist(state)).pipe(
    Effect.result,
    Effect.as(result)
  );
}

export function recoverPublication(
  platform: string,
  state: Record<string, unknown>,
  values: object,
  target?: {
    postId?: unknown;
    connectionId?: unknown;
    profileId: unknown;
    googleBusinessAccount?: unknown;
    linkedinTargetType?: unknown;
  }
) {
  const receipt = confirmed.safeParse(state).data;
  if (
    !(receipt && target) ||
    receipt.platform !== platform ||
    receipt.postId !== target.postId ||
    receipt.connectionId !== target.connectionId ||
    receipt.profileId !== target.profileId
  ) {
    return;
  }
  switch (receipt.platform) {
    case "LINKEDIN": {
      const page = isLinkedInPage(
        receipt.profileId,
        typeof target.linkedinTargetType === "string"
          ? target.linkedinTargetType
          : undefined
      );
      if (
        receipt.organization !== page ||
        !("visibility" in values) ||
        receipt.visibility !== values.visibility ||
        linkedInAudienceIssue(receipt.visibility, page)
      ) {
        return;
      }
      break;
    }
    case "FARCASTER": {
      const channel = "channelId" in values ? values.channelId : undefined;
      if (channel !== undefined && typeof channel !== "string") {
        return;
      }
      if (receipt.channelId !== (channel?.trim() || null)) {
        return;
      }
      break;
    }
    default: {
      if (
        typeof target.googleBusinessAccount !== "string" ||
        !receipt.remoteId.startsWith(
          `${target.googleBusinessAccount}/${receipt.profileId}/localPosts/`
        ) ||
        !("topicType" in values) ||
        receipt.topicType !== values.topicType
      ) {
        return;
      }
      break;
    }
  }
  return publication(receipt);
}
