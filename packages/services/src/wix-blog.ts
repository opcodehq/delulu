import { WixOptions, type WixTermPage } from "@delulu/core/domain/article";
import { renderArticleRicos } from "@delulu/core/domain/content-renderer";
import { wixGuidPattern, wixTermFields } from "@delulu/core/publishing/wix";
import { Effect, Schema } from "effect";
import {
  type ArticleDestination,
  type DestinationConnection,
  type DestinationContent,
  type DestinationPublishInput,
  type DestinationVerifyInput,
  publicUrl,
  type ValidatedContent,
} from "./article-destination";
import { type CmsHttp, CmsRequestError } from "./cms-http";
import {
  base64UrlDecodeString,
  base64UrlEncodeBytes,
  hmacSha256,
  timingSafeEqual,
} from "./crypto";

const api = "https://www.wixapis.com";
const maxDraftBytes = 400_000;

export interface WixAppConfig {
  readonly appId: string;
  readonly appSecret: string;
  /** Post-installation callback registered for the app. */
  readonly redirectUri: string;
  /** Required while the app is unlisted in the App Market. */
  readonly shareUrlId: string;
}

export const WixSettings = Schema.Struct({
  memberId: Schema.String,
  memberName: Schema.String,
});
const Token = Schema.Struct({
  access_token: Schema.String.check(Schema.isMinLength(1)),
});
const SignedInstance = Schema.Struct({ instanceId: Schema.String });
const Instance = Schema.Struct({
  instance: Schema.Struct({ instanceId: Schema.String }),
  site: Schema.Struct({
    siteId: Schema.String,
    siteDisplayName: Schema.optional(Schema.String),
    url: Schema.optional(Schema.String),
  }),
});
const Member = Schema.Struct({
  id: Schema.String,
  profile: Schema.optional(
    Schema.Struct({ nickname: Schema.optional(Schema.String) })
  ),
});
const PageUrl = Schema.Struct({
  base: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
});
const WixId = Schema.String.check(Schema.isPattern(wixGuidPattern));
const Terms = Schema.Array(
  Schema.Struct({ id: WixId, label: Schema.optional(Schema.String) })
);
const TermResponse = Schema.Struct({
  pagingMetadata: Schema.optional(
    Schema.Struct({
      offset: Schema.optional(Schema.Int),
      count: Schema.optional(Schema.Int),
      total: Schema.optional(Schema.Int),
    })
  ),
  categories: Schema.optional(Terms),
  tags: Schema.optional(Terms),
});
const DraftPost = Schema.Struct({
  id: WixId,
  categoryIds: Schema.optional(Schema.Array(Schema.String)),
  tagIds: Schema.optional(Schema.Array(Schema.String)),
  title: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  hasUnpublishedChanges: Schema.optional(Schema.Boolean),
  url: Schema.optional(PageUrl),
  richContent: Schema.optional(Schema.Unknown),
  excerpt: Schema.optional(Schema.String),
  memberId: Schema.optional(Schema.String),
  seoSlug: Schema.optional(Schema.String),
  heroImage: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        url: Schema.String,
        altText: Schema.optional(Schema.String),
      })
    )
  ),
});
const DraftResponse = Schema.Struct({ draftPost: DraftPost });
const PublishResponse = Schema.Struct({ postId: WixId });

const schemePattern = /^https?:\/\//;
const paddingPattern = /=+$/;
const trailingSlashes = /\/+$/;
const leadingSlashes = /^\/+/;

const rejected = (message: string) =>
  new CmsRequestError({ message, outcome: "rejected" });
const unconfirmed = () =>
  new CmsRequestError({
    message: "Wix returned an unconfirmed blog post receipt",
    outcome: "unknown",
  });

/** The external install flow: Wix installs the app, then redirects with a signed instance. */
export const wixInstallUrl = (config: WixAppConfig, state: string): string => {
  const callback = new URL(config.redirectUri);
  callback.searchParams.set("state", state);
  const url = new URL("https://www.wix.com/app-installer");
  url.searchParams.set("appId", config.appId);
  if (config.shareUrlId) {
    url.searchParams.set("shareUrlId", config.shareUrlId);
  }
  url.searchParams.set("postInstallationUrl", callback.href);
  return url.href;
};

/** Verifies `signedInstance` (HMAC-SHA256 with the app secret) and that it names the given instance. */
export const verifyWixSignedInstance = async (
  appSecret: string,
  signedInstance: string,
  instanceId: string
): Promise<boolean> => {
  const separator = signedInstance.indexOf(".");
  if (separator <= 0) {
    return false;
  }
  const signature = signedInstance.slice(0, separator);
  const data = signedInstance.slice(separator + 1);
  const expected = base64UrlEncodeBytes(await hmacSha256(appSecret, data));
  if (!timingSafeEqual(expected, signature.replace(paddingPattern, ""))) {
    return false;
  }
  try {
    const payload = Schema.decodeUnknownSync(SignedInstance)(
      JSON.parse(base64UrlDecodeString(data))
    );
    return payload.instanceId === instanceId;
  } catch {
    return false;
  }
};

/** Creates an instance access token. Any failure happens before a content write, so it is a rejection. */
export const wixAccessToken = (
  http: CmsHttp["Service"],
  config: WixAppConfig,
  instanceId: string
) =>
  http
    .request({
      url: `${api}/oauth2/token`,
      method: "POST",
      json: {
        grant_type: "client_credentials",
        client_id: config.appId,
        client_secret: config.appSecret,
        instance_id: instanceId,
      },
    })
    .pipe(
      Effect.flatMap((value) => Schema.decodeUnknownEffect(Token)(value)),
      Effect.mapError(() =>
        rejected("Wix authorization failed. Reinstall the app on the site.")
      ),
      Effect.map((token) => token.access_token)
    );

const siteUrl = (value: string | undefined, siteId: string) =>
  (value && publicUrl(value)) ??
  `https://manage.wix.com/dashboard/${encodeURIComponent(siteId)}`;

export const wixInstance = (http: CmsHttp["Service"], token: string) =>
  http
    .request({
      url: `${api}/apps/v1/instance`,
      method: "GET",
      headers: { authorization: token },
    })
    .pipe(
      Effect.flatMap((value) => Schema.decodeUnknownEffect(Instance)(value)),
      Effect.mapError(() => rejected("Wix returned an invalid site response")),
      Effect.map((value) => ({
        instanceId: value.instance.instanceId,
        siteId: value.site.siteId,
        name: value.site.siteDisplayName || "Wix site",
        siteUrl: siteUrl(value.site.url, value.site.siteId),
      }))
    );

const memberName = (member: typeof Member.Type) =>
  member.profile?.nickname || member.id;

export const wixMembers = (http: CmsHttp["Service"], token: string) =>
  http
    .request({
      url: `${api}/members/v1/members/query`,
      method: "POST",
      headers: { authorization: token },
      json: { query: { paging: { limit: 100 } }, fieldsets: ["PUBLIC"] },
    })
    .pipe(
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(
          Schema.Struct({ members: Schema.Array(Member) })
        )(value)
      ),
      Effect.mapError(() => rejected("Wix returned an invalid member list")),
      Effect.map((value) =>
        value.members.map((member) => ({
          id: member.id,
          name: memberName(member),
        }))
      )
    );

export const wixMember = (
  http: CmsHttp["Service"],
  token: string,
  memberId: string
) =>
  wixGuidPattern.test(memberId)
    ? http
        .request({
          url: `${api}/members/v1/members/${encodeURIComponent(memberId)}`,
          method: "GET",
          headers: { authorization: token },
        })
        .pipe(
          Effect.flatMap((value) =>
            Schema.decodeUnknownEffect(Schema.Struct({ member: Member }))(value)
          ),
          Effect.map((value) => ({
            id: value.member.id,
            name: memberName(value.member),
          })),
          Effect.catch(() => Effect.succeed(null))
        )
    : Effect.succeed(null);

const draftUrl = (url: typeof PageUrl.Type | undefined) => {
  if (!(url?.base && url.path)) {
    return null;
  }
  const base = schemePattern.test(url.base) ? url.base : `https://${url.base}`;
  try {
    // The path is relative to the site base, which may itself include a path.
    const value = new URL(
      `${base.replace(trailingSlashes, "")}/${url.path.replace(leadingSlashes, "")}`
    );
    return value.protocol === "https:" ? value.href : null;
  } catch {
    return null;
  }
};

const hasInlineCode = (content: ValidatedContent) =>
  content.document.blocks.some(
    (block) =>
      (block.type === "paragraph" ||
        block.type === "heading" ||
        block.type === "quote") &&
      block.children.some(
        (child) => child.type === "text" && child.marks?.includes("code")
      )
  ) ||
  content.document.blocks.some(
    (block) =>
      block.type === "list" &&
      block.items.some((item) =>
        item.some(
          (child) => child.type === "text" && child.marks?.includes("code")
        )
      )
  );

const draftFields = (
  content: DestinationContent,
  options: typeof WixOptions.Type,
  settings: typeof WixSettings.Type
) => ({
  title: content.title,
  excerpt: content.summary ?? "",
  memberId: settings.memberId,
  ...(options.categoryIds
    ? { categoryIds: options.categoryIds.map((id) => id.toLowerCase()) }
    : {}),
  ...(options.tagIds
    ? { tagIds: options.tagIds.map((id) => id.toLowerCase()) }
    : {}),
  richContent: renderArticleRicos(content.document, content.resolveAsset),
  ...(options.slug === undefined ? {} : { seoSlug: options.slug }),
  ...(content.featuredImage === null
    ? {}
    : {
        heroImage: {
          url: content.featuredImage.url,
          ...(content.featuredImage.altText === undefined
            ? {}
            : { altText: content.featuredImage.altText }),
        },
      }),
});

// Wix assigns node IDs and adds metadata. Compare the authored fields,
// including ordered children, decorations, link destinations and images.
function matchesRicos(expected: unknown, actual: unknown): boolean {
  if (Array.isArray(expected)) {
    if (actual === undefined && expected.length === 0) {
      return true;
    }
    return (
      Array.isArray(actual) &&
      expected.length === actual.length &&
      expected.every((value, index) => matchesRicos(value, actual[index]))
    );
  }
  if (expected === null || typeof expected !== "object") {
    return expected === actual;
  }
  if (!actual || typeof actual !== "object" || Array.isArray(actual)) {
    return false;
  }
  const remote = actual as Record<string, unknown>;
  return Object.entries(expected).every(
    ([key, value]) =>
      key === "id" ||
      (key === "paragraphData" && remote[key] === undefined) ||
      matchesRicos(value, remote[key])
  );
}

const asWixOptions = (options: unknown) =>
  Schema.decodeUnknownEffect(WixOptions)(options, {
    onExcessProperty: "error",
  }).pipe(
    Effect.mapError(() =>
      rejected("Check the Wix publication options and selected IDs")
    )
  );
const settingsOf = (connection: DestinationConnection) =>
  Schema.decodeUnknownEffect(WixSettings)(connection.settings).pipe(
    Effect.mapError(() =>
      rejected("Choose a Wix blog author before publishing")
    )
  );

const decodeDraft = (value: unknown) =>
  Schema.decodeUnknownEffect(DraftResponse)(value).pipe(
    Effect.mapError(unconfirmed),
    Effect.map((response) => response.draftPost)
  );

function sameIds(
  expected: readonly string[],
  actual: readonly string[] | undefined
) {
  if (!actual || actual.length !== expected.length) {
    return false;
  }
  const ids = new Set(actual.map((id) => id.toLowerCase()));
  return ids.size === expected.length && expected.every((id) => ids.has(id));
}

function queryTerms(
  http: CmsHttp["Service"],
  token: string,
  kind: WixTermPage["kind"],
  query: Record<string, unknown>
) {
  return http
    .request({
      method: "POST",
      url: `${api}/blog/v3/${kind}/query`,
      headers: { authorization: token },
      json: { query },
    })
    .pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(TermResponse)),
      Effect.mapError(() =>
        rejected(
          `Unable to check Wix ${kind}. Check the site's Read Blog permission and retry.`
        )
      )
    );
}

export const wixTermPage = Effect.fnUntraced(function* (
  http: CmsHttp["Service"],
  token: string,
  kind: WixTermPage["kind"],
  offset: number
) {
  const limit = 50;
  const response = yield* queryTerms(http, token, kind, {
    paging: { offset, limit },
    sort: [
      { fieldName: "label", order: "ASC" },
      { fieldName: "id", order: "ASC" },
    ],
  });
  const rows = response[kind];
  const meta = response.pagingMetadata;
  if (
    !rows ||
    rows.length > limit ||
    (meta?.offset !== undefined && meta.offset !== offset) ||
    (meta?.count !== undefined && meta.count !== rows.length)
  ) {
    return yield* rejected("Wix returned an inconsistent result page");
  }
  const items: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = row.id.toLowerCase();
    const name = row.label?.trim();
    if (!name || seen.has(id)) {
      return yield* rejected("Wix returned an invalid category or tag");
    }
    seen.add(id);
    items.push({ id, name });
  }
  const end = offset + items.length;
  const more =
    meta?.total === undefined ? items.length === limit : end < meta.total;
  if (
    (more && !items.length) ||
    (items.length && meta?.total !== undefined && meta.total < end)
  ) {
    return yield* rejected("Wix returned inconsistent category or tag counts");
  }
  return { kind, items, offset, nextOffset: more ? end : null };
});

// Wix can silently omit unknown categories. Check membership before any blog
// mutation and compare the saved selections again on every receipt.
const checkTerms = Effect.fnUntraced(function* (
  http: CmsHttp["Service"],
  token: string,
  fields: ReturnType<typeof draftFields>,
  beforeWrite: DestinationPublishInput["beforeWrite"]
) {
  for (const { field, name } of wixTermFields) {
    const ids = fields[field];
    if (!ids) {
      continue;
    }
    yield* beforeWrite;
    const response = yield* queryTerms(http, token, name, {
      filter: { id: { $in: ids } },
      paging: { limit: ids.length },
    });
    if (
      !sameIds(
        ids,
        response[name]?.map((row) => row.id)
      )
    ) {
      return yield* rejected(
        `Choose existing ${name} from the connected Wix site`
      );
    }
  }
});

function needsDraftRead(
  remote: typeof DraftPost.Type,
  fields: ReturnType<typeof draftFields>
) {
  return (
    remote.richContent === undefined ||
    wixTermFields.some(
      ({ field }) => fields[field] !== undefined && remote[field] === undefined
    )
  );
}

function matchesDraft(
  remote: typeof DraftPost.Type,
  expected: ReturnType<typeof draftFields>
) {
  return (
    remote.title === expected.title &&
    remote.memberId === expected.memberId &&
    wixTermFields.every(
      ({ field }) =>
        expected[field] === undefined || sameIds(expected[field], remote[field])
    ) &&
    remote.excerpt === expected.excerpt &&
    (expected.seoSlug === undefined || remote.seoSlug === expected.seoSlug) &&
    (expected.heroImage
      ? remote.heroImage?.url === expected.heroImage.url &&
        (expected.heroImage.altText === undefined ||
          remote.heroImage.altText === expected.heroImage.altText)
      : !remote.heroImage) &&
    matchesRicos(expected.richContent, remote.richContent)
  );
}

// PUBLISHED can describe an older live version while the draft has newer edits.
function isPublishedVersion(draft: typeof DraftPost.Type) {
  return draft.status === "PUBLISHED" && draft.hasUnpublishedChanges === false;
}

function readDraft(http: CmsHttp["Service"], token: string, id: string) {
  return http
    .request({
      url: `${api}/blog/v3/draft-posts/${encodeURIComponent(id)}?fieldsets=RICH_CONTENT&fieldsets=URL`,
      method: "GET",
      headers: { authorization: token },
    })
    .pipe(Effect.flatMap(decodeDraft));
}

export const makeWixDestination = (
  http: CmsHttp["Service"],
  config: WixAppConfig
): ArticleDestination => ({
  label: "Wix",
  remoteIdHint: "Wix draft post ID",
  normalizeRemoteId: (value) => {
    const trimmed = value.trim().toLowerCase();
    return wixGuidPattern.test(trimmed) ? trimmed : null;
  },
  validate: (content) => {
    if (content.title.length > 200) {
      return "Wix post titles are limited to 200 characters";
    }
    if ((content.summary ?? "").length > 500) {
      return "Wix post excerpts are limited to 500 characters";
    }
    if (hasInlineCode(content)) {
      return "Wix rich content has no inline code style. Remove inline code formatting or use a code block.";
    }
    return null;
  },
  publish: Effect.fnUntraced(function* (input: DestinationPublishInput) {
    const options = yield* asWixOptions(input.options);
    const settings = yield* settingsOf(input.connection);
    const fields = draftFields(input.content, options, settings);
    if (
      new TextEncoder().encode(JSON.stringify(fields)).byteLength >
      maxDraftBytes
    ) {
      return yield* rejected(
        "This article exceeds the Wix draft post size limit"
      );
    }
    const token = yield* wixAccessToken(
      http,
      config,
      input.connection.credential
    );
    const headers = { authorization: token };
    yield* checkTerms(http, token, fields, input.beforeWrite);
    const inspectDraft = (id: string) =>
      readDraft(http, token, id).pipe(Effect.mapError(unconfirmed));
    if (input.operation === "update") {
      yield* input.beforeWrite;
      const draft = yield* http
        .request({
          url: `${api}/blog/v3/draft-posts/${encodeURIComponent(input.remoteId!)}`,
          method: "PATCH",
          headers,
          json: {
            draftPost: { id: input.remoteId, ...fields },
            action:
              options.status === "published" ? "UPDATE_PUBLISH" : "UPDATE",
            fieldsets: ["URL"],
          },
        })
        .pipe(Effect.flatMap(decodeDraft));
      let current = draft;
      if (
        draft.id === input.remoteId &&
        (needsDraftRead(draft, fields) ||
          (options.status === "published" &&
            draft.hasUnpublishedChanges === undefined))
      ) {
        // The PATCH may have succeeded. An interrupted read cannot authorize another write.
        yield* input.beforeWrite.pipe(Effect.mapError(unconfirmed));
        current = yield* inspectDraft(draft.id);
      }
      const statusMatches =
        current.id === input.remoteId &&
        matchesDraft(current, fields) &&
        (options.status === "published"
          ? isPublishedVersion(current)
          : current.status === "PUBLISHED" || current.status === "UNPUBLISHED");
      return {
        remoteId: draft.id,
        remoteUrl: statusMatches ? draftUrl(current.url) : null,
        remoteLiveId: input.remoteLiveId,
        statusMatches,
      };
    }
    // A create is two writes: the draft, then publication. The draft identity is
    // checkpointed first so a retry publishes the same draft instead of a copy.
    let draftId = input.remoteId;
    let saved: typeof DraftPost.Type | undefined;
    if (draftId === null) {
      yield* input.beforeWrite;
      const draft = yield* http
        .request({
          url: `${api}/blog/v3/draft-posts`,
          method: "POST",
          headers,
          json: { draftPost: fields, publish: false, fieldsets: ["URL"] },
        })
        .pipe(Effect.flatMap(decodeDraft));
      draftId = draft.id;
      yield* input.checkpoint(draftId);
      if (draft.status !== "UNPUBLISHED") {
        return yield* unconfirmed();
      }
      saved = draft;
    }
    // A checkpoint identifies a mutable draft. A retry must inspect it again.
    if (!saved || needsDraftRead(saved, fields)) {
      yield* options.status === "draft"
        ? input.beforeWrite.pipe(Effect.mapError(unconfirmed))
        : input.beforeWrite;
      saved = yield* inspectDraft(draftId);
    }
    if (
      saved.id !== draftId ||
      saved.status !== "UNPUBLISHED" ||
      !matchesDraft(saved, fields)
    ) {
      return yield* unconfirmed();
    }
    if (options.status === "draft") {
      return {
        remoteId: draftId,
        remoteUrl: null,
        remoteLiveId: null,
        statusMatches: true,
      };
    }
    yield* input.beforeWrite;
    const published = yield* http
      .request({
        url: `${api}/blog/v3/draft-posts/${encodeURIComponent(draftId)}/publish`,
        method: "POST",
        headers,
        json: {},
      })
      .pipe(
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(PublishResponse)(value).pipe(
            Effect.mapError(unconfirmed)
          )
        ),
        Effect.mapError((error) =>
          error.outcome === "rejected"
            ? rejected(
                "Wix saved the draft but rejected publishing it. Retrying publishes the same draft."
              )
            : error
        )
      );
    // Publishing only returns a post ID. Retain it even if the check fails.
    const confirmation = yield* input.beforeWrite.pipe(
      Effect.flatMap(() => inspectDraft(draftId)),
      Effect.result
    );
    const current =
      confirmation._tag === "Success" ? confirmation.success : null;
    const statusMatches =
      current?.id === draftId &&
      isPublishedVersion(current) &&
      matchesDraft(current, fields);
    return {
      remoteId: draftId,
      remoteUrl: statusMatches ? draftUrl(current.url) : null,
      remoteLiveId: published.postId,
      statusMatches,
    };
  }),
  verify: Effect.fnUntraced(function* (input: DestinationVerifyInput) {
    const options = yield* asWixOptions(input.options);
    const token = yield* wixAccessToken(
      http,
      config,
      input.connection.credential
    );
    const remote = yield* readDraft(http, token, input.remoteId).pipe(
      Effect.mapError(() => rejected("Wix returned an invalid response"))
    );
    const settings = yield* settingsOf(input.connection);
    const expected = draftFields(input.content, options, settings);
    return {
      matches:
        remote.id === input.remoteId &&
        matchesDraft(remote, expected) &&
        (options.status === "published"
          ? isPublishedVersion(remote)
          : remote.status === "UNPUBLISHED" ||
            (input.operation === "update" &&
              remote.status === "PUBLISHED" &&
              remote.hasUnpublishedChanges === true)),
      remoteUrl: options.status === "published" ? draftUrl(remote.url) : null,
      remoteLiveId: null,
    };
  }),
});
