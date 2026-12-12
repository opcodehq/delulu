import { InsightMedia } from "@delulu/core/domain/analytics";
import { Effect, Schema } from "effect";
import { dailyInsights, date, dayMs, type ReportDates } from "./daily-insights";
import { fetchInsightsJson, providerError } from "./insights-http";

interface Account {
  readonly profileId: string;
  readonly targetType?: string | null;
  readonly accessToken: string;
}
interface Delivery {
  readonly id: string;
  readonly publishedAt: string;
}
interface Counts {
  impressions: number | null;
  engagements: number | null;
  followersGained: null;
}
const invalid = () =>
  providerError("Invalid LinkedIn reporting response or destination", false);
const origin = "https://api.linkedin.com";
const organizationUrn = /^urn:li:organization:\d+$/;
const postUrn = /^urn:li:(share|ugcPost):\d{1,20}$/;
const organization = Effect.fn("LinkedIn.verifyDestination")(function* (
  account: Account
) {
  const { profileId, targetType, accessToken } = account;
  if (targetType === "organization") {
    if (!organizationUrn.test(profileId)) {
      return yield* invalid();
    }
    return true;
  }
  if (targetType !== "member" || !profileId || profileId.startsWith("urn:")) {
    return yield* invalid();
  }
  // The member finder always represents the bearer, even for a Page admin.
  const user = yield* fetchInsightsJson(
    Schema.Struct({ sub: Schema.String }),
    new URL(origin + "/v2/userinfo"),
    accessToken,
    "LinkedIn"
  );
  if (user.sub !== profileId) {
    return yield* invalid();
  }
  return false;
});

const pageResponse = Schema.Struct({
  elements: Schema.Array(
    Schema.Struct({
      organizationalEntity: Schema.String,
      timeRange: Schema.optional(
        Schema.Struct({ start: Schema.Int, end: Schema.Int })
      ),
      share: Schema.optional(Schema.String),
      ugcPost: Schema.optional(Schema.String),
      totalShareStatistics: Schema.Struct({
        impressionCount: Schema.optional(Schema.Int),
        likeCount: Schema.optional(Schema.Int),
        commentCount: Schema.optional(Schema.Int),
        shareCount: Schema.optional(Schema.Int),
      }),
    })
  ),
});
const pageStats = Effect.fn("LinkedIn.pageStats")(function* (
  account: Account,
  query: string,
  ids?: readonly string[]
) {
  const url = new URL(
    origin +
      "/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=" +
      encodeURIComponent(account.profileId) +
      "&" +
      query
  );
  const { elements } = yield* fetchInsightsJson(
    pageResponse,
    url,
    account.accessToken,
    "LinkedIn"
  );
  const counts = new Map<string, Counts>();
  for (const row of elements) {
    if (row.organizationalEntity !== account.profileId) {
      return yield* invalid();
    }
    const interval = row.timeRange;
    const id = row.share ?? row.ugcPost;
    let key: string;
    if (ids) {
      if (!(id && ids.includes(id)) || interval || (row.share && row.ugcPost)) {
        return yield* invalid();
      }
      key = id;
    } else {
      if (
        id ||
        !interval ||
        interval.start % dayMs !== 0 ||
        interval.end - interval.start !== dayMs ||
        !Number.isFinite(new Date(interval.start).getTime())
      ) {
        return yield* invalid();
      }
      key = date(interval.start);
    }
    if (counts.has(key)) {
      return yield* invalid();
    }
    const { impressionCount, likeCount, commentCount, shareCount } =
      row.totalShareStatistics;
    counts.set(key, {
      impressions: impressionCount ?? null,
      engagements:
        likeCount === undefined ||
        commentCount === undefined ||
        shareCount === undefined
          ? null
          : likeCount + commentCount + shareCount,
      followersGained: null,
    });
  }
  return counts;
});

const calendar = Schema.Struct({
  year: Schema.Int,
  month: Schema.Int,
  day: Schema.Int,
});
const memberResponse = Schema.Struct({
  elements: Schema.Array(
    Schema.Struct({
      count: Schema.Int,
      metricType: Schema.Union([
        Schema.String,
        Schema.Record(Schema.String, Schema.String),
      ]),
      targetEntity: Schema.optional(
        Schema.Record(Schema.String, Schema.String)
      ),
      dateRange: Schema.optional(
        Schema.Struct({ start: calendar, end: calendar })
      ),
    })
  ),
});
function restDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return "(day:" + day + ",month:" + month + ",year:" + year + ")";
}
function calendarDay(value: typeof calendar.Type) {
  const time = Date.UTC(value.year, value.month - 1, value.day);
  const parsed = new Date(time);
  return parsed.getUTCFullYear() === value.year &&
    parsed.getUTCMonth() + 1 === value.month &&
    parsed.getUTCDate() === value.day
    ? time
    : Number.NaN;
}
const metrics = ["IMPRESSION", "REACTION", "COMMENT", "RESHARE"] as const;
const memberStats = Effect.fn("LinkedIn.memberStats")(function* (
  account: Account,
  scope: ReportDates | string
) {
  const post = typeof scope === "string";
  const query = post
    ? "q=entity&entity=(" +
      scope.split(":")[2] +
      ":" +
      encodeURIComponent(scope) +
      ")&aggregation=TOTAL"
    : "q=me&aggregation=DAILY&dateRange=(start:" +
      restDate(scope.since) +
      ",end:" +
      restDate(scope.until) +
      ")";
  const rows = new Map<
    string,
    Partial<Record<(typeof metrics)[number], number>>
  >();
  yield* Effect.forEach(
    metrics,
    (metric) =>
      Effect.gen(function* () {
        const url = new URL(
          origin +
            "/rest/memberCreatorPostAnalytics?" +
            query +
            "&queryType=" +
            metric
        );
        const { elements } = yield* fetchInsightsJson(
          memberResponse,
          url,
          account.accessToken,
          "LinkedIn",
          post ? () => ({ elements: [] }) : undefined
        );
        for (const row of elements) {
          const types =
            typeof row.metricType === "string"
              ? [row.metricType]
              : Object.values(row.metricType);
          if (types.length !== 1 || types[0] !== metric) {
            return yield* invalid();
          }
          let key: string;
          if (post) {
            const target = Object.values(row.targetEntity ?? {});
            if (target.length !== 1 || target[0] !== scope) {
              return yield* invalid();
            }
            key = scope;
          } else {
            if (!row.dateRange || row.targetEntity) {
              return yield* invalid();
            }
            const start = calendarDay(row.dateRange.start);
            if (calendarDay(row.dateRange.end) - start !== dayMs) {
              return yield* invalid();
            }
            key = date(start);
          }
          const values = rows.get(key) ?? {};
          if (values[metric] !== undefined) {
            return yield* invalid();
          }
          values[metric] = row.count;
          rows.set(key, values);
        }
      }),
    { concurrency: 2, discard: true }
  );
  const counts = new Map<string, Counts>();
  for (const [key, { IMPRESSION, REACTION, COMMENT, RESHARE }] of rows) {
    counts.set(key, {
      impressions: IMPRESSION ?? null,
      engagements:
        REACTION === undefined || COMMENT === undefined || RESHARE === undefined
          ? null
          : REACTION + COMMENT + RESHARE,
      followersGained: null,
    });
  }
  return counts;
});

export const linkedinPeriod = Effect.fn("LinkedIn.period")(function* (
  account: Account,
  range: ReportDates
) {
  const page = yield* organization(account);
  const counts = page
    ? yield* pageStats(
        account,
        "timeIntervals=(timeRange:(start:" +
          Date.parse(range.since) +
          ",end:" +
          Date.parse(range.until) +
          "),timeGranularityType:DAY)"
      )
    : yield* memberStats(account, range);
  return dailyInsights(range, counts);
});

export const linkedinPosts = Effect.fn("LinkedIn.posts")(function* (
  account: Account,
  posts: readonly Delivery[]
) {
  if (!posts.length) {
    return [];
  }
  if (posts.length > 5 || posts.some((post) => !postUrn.test(post.id))) {
    return yield* invalid();
  }
  const page = yield* organization(account);
  const counts = new Map<string, Counts>();
  if (page) {
    for (const type of ["share", "ugcPost"]) {
      const ids = posts
        .map((post) => post.id)
        .filter((id) => id.startsWith("urn:li:" + type + ":"));
      if (!ids.length) {
        continue;
      }
      const query =
        type === "share"
          ? "shares=List(" + ids.map(encodeURIComponent).join(",") + ")"
          : ids
              .map((id, i) => "ugcPosts[" + i + "]=" + encodeURIComponent(id))
              .join("&");
      for (const [id, value] of yield* pageStats(account, query, ids)) {
        counts.set(id, value);
      }
    }
  } else {
    // Each post takes four requests. Keep the same two-request ceiling as daily reports.
    for (const { id } of posts) {
      const value = (yield* memberStats(account, id)).get(id);
      if (value) {
        counts.set(id, value);
      }
    }
  }
  return posts.map(({ id, publishedAt }) =>
    InsightMedia.make({
      id,
      publishedAt,
      caption: null,
      mediaType: "POST",
      permalink: "https://www.linkedin.com/feed/update/" + id + "/",
      reach: null,
      impressions: counts.get(id)?.impressions ?? null,
      engagements: counts.get(id)?.engagements ?? null,
    })
  );
});
