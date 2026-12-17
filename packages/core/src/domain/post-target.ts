import { Effect, Schema } from "effect";
import { Model } from "effect/schema";
import { ConnectionId, PostGroupId, PostId, PostTargetId } from "../kernel/ids";
import {
  blueskyCardIssue,
  blueskyLanguageIssue,
  blueskyPostCid,
  blueskyPostUri,
} from "../publishing/bluesky";
import { isDestinationLink } from "../publishing/destination-link";
import { GoogleBusinessTargetValues } from "../publishing/google-business";
import {
  linkedInAudiences,
  linkedInCardIssue,
  linkedInContentIssue,
  linkedInMentionUrn,
  linkedInPollDurations,
  linkedInPostUrn,
} from "../publishing/linkedin";
import { PinterestTargetValues } from "../publishing/pinterest";
import { spotlightLocale } from "../publishing/snapchat";
import {
  threadsPreviewIssue,
  threadsReplyChoices,
  threadsTopicIssue,
} from "../publishing/threads";
import {
  parseTwitterPostId,
  twitterReplyChoices,
  validPollChoice,
  xPollLimits,
} from "../publishing/twitter";
import {
  youtubeCategoryIdPattern,
  youtubeRegionPattern,
} from "../publishing/youtube";
import {
  domainErrorFields,
  entityFields,
  JsonColumn,
  JsonObject,
  repository,
} from "./shared";

export const TargetStatus = Schema.Literals([
  "pending",
  "publishing",
  "published",
  "failed",
]);
export type TargetStatus = typeof TargetStatus.Type;
const settings = <Platform extends string, Values extends Schema.Top>(
  platform: Platform,
  values: Values
) => Schema.Struct({ platform: Schema.Literal(platform), values });
export const BlueskyPostRef = Schema.Struct({
  uri: Schema.String.check(Schema.isPattern(blueskyPostUri)),
  cid: Schema.String.check(Schema.isPattern(blueskyPostCid)),
});
const linkCard = Schema.Struct({
  uri: Schema.String,
  title: Schema.String,
  description: Schema.optional(Schema.String),
});
export const PlatformSettings = Schema.Union([
  settings(
    "SNAPCHAT",
    Schema.Struct({
      locale: Schema.String.check(Schema.isPattern(spotlightLocale)),
    })
  ),
  settings(
    "BLUESKY",
    Schema.Struct({
      card: Schema.optional(
        linkCard.check(
          Schema.makeFilter((card) => blueskyCardIssue(card) ?? true)
        )
      ),
      replyDisabled: Schema.optional(Schema.Boolean),
      reference: Schema.optional(
        Schema.Struct({
          kind: Schema.Literals(["quote", "reply"]),
          post: BlueskyPostRef,
          root: BlueskyPostRef,
        })
      ),
      languages: Schema.optional(
        Schema.Array(Schema.String).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(3),
          Schema.makeFilter((tags) => blueskyLanguageIssue(tags) ?? true)
        )
      ),
    })
  ),
  settings(
    "FACEBOOK",
    Schema.Struct({
      privacy: Schema.Literals(["PUBLIC", "FRIENDS", "ONLY_ME"]),
      shareToStory: Schema.optional(Schema.Boolean),
      destinationLink: Schema.optional(
        Schema.String.check(
          Schema.makeFilter(
            (value) =>
              isDestinationLink(value) ||
              "Enter an HTTP or HTTPS link without credentials"
          )
        )
      ),
    })
  ),
  settings(
    "FARCASTER",
    Schema.Struct({ channelId: Schema.optional(Schema.String) })
  ),
  settings("GOOGLE_BUSINESS", GoogleBusinessTargetValues),
  settings(
    "INSTAGRAM",
    Schema.Struct({
      shareToFeed: Schema.Boolean,
      shareToStory: Schema.Boolean,
      trialReels: Schema.Boolean,
      graduationStrategy: Schema.Literals(["MANUAL", "SS_PERFORMANCE"]),
    })
  ),
  settings(
    "LINKEDIN",
    Schema.Struct({
      visibility: Schema.Literals(linkedInAudiences),
      disableResharing: Schema.optional(Schema.Boolean),
      card: Schema.optional(
        linkCard.check(
          Schema.makeFilter((card) => linkedInCardIssue(card) ?? true)
        )
      ),
      mentions: Schema.optional(
        Schema.Array(
          Schema.Struct({
            start: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
            name: Schema.String.check(Schema.isMinLength(1)),
            urn: Schema.String.check(Schema.isPattern(linkedInMentionUrn)),
          })
        ).check(Schema.isMinLength(1))
      ),
      reshareOf: Schema.optional(
        Schema.String.check(Schema.isPattern(linkedInPostUrn))
      ),
      poll: Schema.optional(
        Schema.Struct({
          question: Schema.String,
          options: Schema.Array(Schema.String),
          duration: Schema.Literals(linkedInPollDurations),
        })
      ),
    }).check(
      Schema.makeFilter(
        (values) => linkedInContentIssue(values)?.message ?? true
      )
    )
  ),
  settings("PINTEREST", PinterestTargetValues),
  settings(
    "THREADS",
    Schema.Struct({
      replyControl: Schema.Literals(threadsReplyChoices),
      topicTag: Schema.optional(
        Schema.String.check(
          Schema.makeFilter((value) => threadsTopicIssue(value) ?? true)
        )
      ),
      previewLink: Schema.optional(
        Schema.String.check(
          Schema.makeFilter((value) => threadsPreviewIssue(value) ?? true)
        )
      ),
    })
  ),
  settings(
    "TIKTOK",
    Schema.Struct({
      privacy: Schema.Literals([
        "PUBLIC_TO_EVERYONE",
        "MUTUAL_FOLLOW_FRIENDS",
        "FOLLOWER_OF_CREATOR",
        "SELF_ONLY",
      ]),
      allowComments: Schema.Boolean,
      allowDuet: Schema.Boolean,
      allowStitch: Schema.Boolean,
      promotionContent: Schema.Literals(["NONE", "SELF", "PAID", "BOTH"]),
      isAigc: Schema.optional(Schema.Boolean),
    })
  ),
  settings(
    "TWITTER",
    Schema.Struct({
      replyRestriction: Schema.Literals(twitterReplyChoices),
      poll: Schema.optional(
        Schema.Struct({
          options: Schema.Array(
            Schema.String.check(
              Schema.makeFilter(
                (value) =>
                  validPollChoice(value) ||
                  "Enter a poll choice of 1–25 characters"
              )
            )
          ).check(
            Schema.isMinLength(xPollLimits.minChoices),
            Schema.isMaxLength(xPollLimits.maxChoices)
          ),
          durationMinutes: Schema.Int.check(
            Schema.isBetween({
              minimum: xPollLimits.minMinutes,
              maximum: xPollLimits.maxMinutes,
            })
          ),
        })
      ),
      format: Schema.optional(Schema.Literals(["post", "article"])),
      replyToTweetId: Schema.optional(
        Schema.String.check(
          Schema.makeFilter(
            (value) =>
              Boolean(parseTwitterPostId(value)) ||
              "Enter a valid X reply target"
          )
        )
      ),
      quoteTweetId: Schema.optional(
        Schema.String.check(
          Schema.makeFilter(
            (value) =>
              !value.trim() ||
              Boolean(parseTwitterPostId(value)) ||
              "Enter a valid X post ID or post URL"
          )
        )
      ),
      articleTitle: Schema.optional(
        Schema.String.check(Schema.isMaxLength(100))
      ),
    })
  ),
  settings(
    "YOUTUBE",
    Schema.Struct({
      privacy: Schema.Literals(["PUBLIC", "PRIVATE", "UNLISTED"]),
      madeForKids: Schema.Boolean,
      ageRestriction: Schema.optional(Schema.Boolean),
      containsSyntheticMedia: Schema.optional(Schema.Boolean),
      hasPaidProductPlacement: Schema.optional(Schema.Boolean),
      category: Schema.optional(
        Schema.Struct({
          id: Schema.String.check(Schema.isPattern(youtubeCategoryIdPattern)),
          regionCode: Schema.String.check(
            Schema.isPattern(youtubeRegionPattern)
          ),
        })
      ),
    })
  ),
]);
export class PostTarget extends Model.Class<PostTarget>("PostTarget")({
  ...entityFields(PostTargetId),
  postId: PostId,
  revisionId: Schema.optional(Schema.NullOr(Schema.String)),
  supersededAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromDate)),
  retrySafe: Schema.optional(Schema.Boolean),
  connectionId: ConnectionId,
  groupId: PostGroupId,
  settings: JsonColumn(PlatformSettings),
  providerState: JsonObject,
  scheduledAt: Schema.NullOr(Schema.DateTimeUtcFromDate),
  status: TargetStatus,
  platformPostId: Schema.NullOr(Schema.String),
  platformPostUrl: Schema.NullOr(Schema.String),
  postedAt: Schema.NullOr(Schema.DateTimeUtcFromDate),
  error: Schema.NullOr(Schema.String),
  attempts: Schema.Number,
}) {}
export class PostTargetError extends Schema.TaggedError<PostTargetError>()(
  "PostTargetError",
  domainErrorFields
) {}
export const makePostTargetRepository = Effect.fn("makePostTargetRepository")(
  () => repository(PostTarget, "id", "post_targets", "PostTargetRepository")
);
