import { Schema } from "effect";
import { z } from "zod";

/** Post kinds the Business Profile local-posts API accepts from publishers. */
export const GOOGLE_BUSINESS_TOPIC_TYPES = [
  "STANDARD",
  "EVENT",
  "OFFER",
] as const;
/** Button types; `GET_OFFER` is deprecated in favor of the OFFER topic. */
export const GOOGLE_BUSINESS_CTA_TYPES = [
  "BOOK",
  "ORDER",
  "SHOP",
  "LEARN_MORE",
  "SIGN_UP",
  "CALL",
] as const;

export const GOOGLE_BUSINESS_MAX_IMAGES = 1;
export const GOOGLE_BUSINESS_SUMMARY_LIMIT = 1500;
export const GOOGLE_BUSINESS_TITLE_LIMIT = 58;
export const GOOGLE_BUSINESS_COUPON_LIMIT = 58;
export const GOOGLE_BUSINESS_TERMS_LIMIT = 5000;

const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export interface GoogleBusinessLocalDateTime {
  readonly date: { year: number; month: number; day: number };
  readonly time: { hours: number; minutes: number };
}

/**
 * Event times are wall-clock values in the location's own time zone, which is
 * exactly what the provider expects (`Date` + `TimeOfDay`, no offset).
 */
export const parseGoogleBusinessDateTime = (
  value: string
): GoogleBusinessLocalDateTime | undefined => {
  const match = LOCAL_DATE_TIME.exec(value);
  if (!match) {
    return undefined;
  }
  const [year, month, day, hours, minutes] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day ||
    hours > 23 ||
    minutes > 59
  ) {
    return undefined;
  }
  return { date: { year, month, day }, time: { hours, minutes } };
};

export const isGoogleBusinessUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
};

const url = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      isGoogleBusinessUrl(value) ||
      "Enter an absolute HTTP(S) URL without credentials"
  )
);
const dateTime = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      Boolean(parseGoogleBusinessDateTime(value)) ||
      "Enter a date and time as YYYY-MM-DDTHH:mm"
  )
);

/** Persisted per-target values. Writes decode strictly; views drop bad fields. */
export const GoogleBusinessTargetValues = Schema.Struct({
  topicType: Schema.Literals(GOOGLE_BUSINESS_TOPIC_TYPES),
  languageCode: Schema.optional(
    Schema.String.check(Schema.isPattern(LANGUAGE_TAG))
  ),
  callToActionType: Schema.optional(Schema.Literals(GOOGLE_BUSINESS_CTA_TYPES)),
  callToActionUrl: Schema.optional(url),
  eventTitle: Schema.optional(
    Schema.String.check(Schema.isMaxLength(GOOGLE_BUSINESS_TITLE_LIMIT))
  ),
  eventStart: Schema.optional(dateTime),
  eventEnd: Schema.optional(dateTime),
  offerCouponCode: Schema.optional(
    Schema.String.check(Schema.isMaxLength(GOOGLE_BUSINESS_COUPON_LIMIT))
  ),
  offerRedeemUrl: Schema.optional(url),
  offerTerms: Schema.optional(
    Schema.String.check(Schema.isMaxLength(GOOGLE_BUSINESS_TERMS_LIMIT))
  ),
});
export type GoogleBusinessSettings = typeof GoogleBusinessTargetValues.Type;

const isGoogleBusinessSettings = Schema.is(GoogleBusinessTargetValues);
/** Provider-input boundary; the Effect schema stays the single definition. */
export const googleBusinessSettingsSchema = z.custom<GoogleBusinessSettings>(
  (value) => isGoogleBusinessSettings(value),
  "Invalid Google Business Profile settings"
);

const filled = (value: string | undefined): value is string =>
  typeof value === "string" && value.trim().length > 0;

/**
 * Cross-field rules shared by the composer, post service and publisher. Fields
 * belonging to another post type are ignored (and never sent), so switching
 * the type in the composer cannot leave a hidden value that blocks publishing.
 */
export function validateGoogleBusinessContent(
  settings: GoogleBusinessSettings,
  segments: readonly {
    readonly text: string;
    readonly media?: readonly unknown[];
  }[]
): string[] {
  const errors: string[] = [];
  if (segments.length !== 1) {
    errors.push("Google Business Profile posts need exactly one segment");
  }
  const text = segments[0]?.text ?? "";
  if (settings.topicType === "STANDARD" && !text.trim()) {
    errors.push("Add a description for your Google Business Profile update");
  }
  if (settings.topicType === "EVENT" || settings.topicType === "OFFER") {
    const noun = settings.topicType === "EVENT" ? "event" : "offer";
    if (!filled(settings.eventTitle)) {
      errors.push(`Add a title for your ${noun}`);
    }
    const start = settings.eventStart
      ? parseGoogleBusinessDateTime(settings.eventStart)
      : undefined;
    const end = settings.eventEnd
      ? parseGoogleBusinessDateTime(settings.eventEnd)
      : undefined;
    if (!(start && end)) {
      errors.push(`Add a start and end date and time for your ${noun}`);
    } else if (settings.eventEnd! <= settings.eventStart!) {
      // Fixed-width local timestamps compare correctly as strings.
      errors.push(`The ${noun} must end after it starts`);
    }
  }
  if (settings.topicType !== "OFFER" && settings.callToActionType) {
    if (settings.callToActionType === "CALL") {
      if (filled(settings.callToActionUrl)) {
        errors.push(
          "The Call button uses the location's phone number; remove the button link"
        );
      }
    } else if (!filled(settings.callToActionUrl)) {
      errors.push("Add a link for the button");
    }
  }
  return errors;
}

export function googleBusinessSegmentIssues(
  text: string,
  mediaTypes: readonly (string | undefined)[]
) {
  const errors: string[] = [];
  if (text.length > GOOGLE_BUSINESS_SUMMARY_LIMIT) {
    errors.push(
      `Google Business Profile posts are limited to ${GOOGLE_BUSINESS_SUMMARY_LIMIT} characters`
    );
  }
  if (mediaTypes.some((type) => type?.toLowerCase() !== "image")) {
    errors.push("Google Business Profile posts support photos only");
  }
  if (mediaTypes.length > GOOGLE_BUSINESS_MAX_IMAGES) {
    errors.push("Google Business Profile posts support one photo");
  }
  return errors;
}

export function googleBusinessSubmissionIssues<T>(
  settings: GoogleBusinessSettings,
  segments: readonly { readonly text: string; readonly media: readonly T[] }[],
  typeOf: (item: T) => string | undefined
) {
  const issues = validateGoogleBusinessContent(settings, segments);
  const first = segments[0];
  if (first) {
    issues.push(
      ...googleBusinessSegmentIssues(first.text, first.media.map(typeOf))
    );
  }
  return issues;
}

/** Composer defaults: a plain update without a button. */
export const DEFAULT_GOOGLE_BUSINESS_SETTINGS: GoogleBusinessSettings = {
  topicType: "STANDARD",
};
