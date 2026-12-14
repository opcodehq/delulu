import {
  isLinkedInAudience,
  isLinkedInPage,
  linkedInAudienceIssue,
  linkedInContentIssue,
} from "@delulu/core/publishing/linkedin";
import type { LinkedInSettings } from "@delulu/core/publishing/post";
import { getValidMediaUrls } from "@delulu/core/publishing/post";
import axios from "axios";
import { Duration, Effect } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  fromUnknownCreate,
  fromUnknownHttp,
  invalidMedia,
  isConnectionError,
  mediaProcessingError,
  mediaProcessingTimeout,
  profileNotFound,
  publishRejected,
} from "../../errors";
import { linkedInPostId, recordPublication } from "../../post-receipt";
import {
  checkPublishAccess,
  requirePublishAccess,
  savePublishProgress,
} from "../../publish-progress";
import { inspectMedia } from "../../remote-media";
import { ConnectionStore } from "../../services/connection-store";
import { ensureFreshCredentials } from "../../services/token-service";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
import { linkedInUpload } from "./checkpoint";
import { linkedInCommentary } from "./commentary";
import {
  linkedinHeaders,
  MAX_DOCUMENT_BYTES,
  MAX_VIDEO_BYTES,
  MIN_VIDEO_BYTES,
  PROVIDER,
  VIDEO_POLL_INTERVAL_MS,
  VIDEO_POLL_MAX_ATTEMPTS,
} from "./constants";
import { linkedinRules } from "./rules";
import { documentRegistration, imageRegistration } from "./upload";
import { uploadVideoParts } from "./video";

interface LinkedInProfile {
  id: string;
  profileId: string;
  accessToken: string;
  username: string;
  targetType: "member" | "organization";
}

interface LinkedInMediaAsset {
  assetUrn: string;
  type: "IMAGE" | "VIDEO" | "DOCUMENT";
  title?: string;
  altText?: string;
}

type PostContentType =
  | "TEXT_ONLY"
  | "SINGLE_IMAGE"
  | "MULTI_IMAGE"
  | "VIDEO"
  | "DOCUMENT";

type VideoStatus =
  | "AVAILABLE"
  | "PROCESSING"
  | "PROCESSING_FAILED"
  | "WAITING_UPLOAD";

const restOptions = (accessToken: string) => ({
  headers: linkedinHeaders(accessToken),
  maxRedirects: 0,
  timeout: 30_000,
});

const binaryHeaders = (accessToken: string) => ({
  Authorization: `Bearer ${accessToken}`,
  "Content-Type": "application/octet-stream",
});

interface UploadTarget {
  accessToken: string;
  owner: string;
  beforeWrite: () => Promise<void>;
}

function writeUpload(
  target: UploadTarget,
  path:
    | "images?action=initializeUpload"
    | "documents?action=initializeUpload"
    | "videos?action=initializeUpload"
    | "videos?action=finalizeUpload",
  body: object
) {
  return Effect.tryPromise({
    try: async () => {
      await target.beforeWrite();
      return axios.post(
        "https://api.linkedin.com/rest/" + path,
        body,
        restOptions(target.accessToken)
      );
    },
    catch: (error) => fromUnknownHttp(PROVIDER, error),
  });
}

const streamMedia = async (
  sourceUrl: string,
  uploadUrl: string,
  { accessToken, beforeWrite }: UploadTarget
) => {
  const source = await fetch(sourceUrl, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!(source.ok && source.body)) {
    await source.body?.cancel();
    throw new Error("Media download failed");
  }
  try {
    await beforeWrite();
  } catch (error) {
    await source.body.cancel();
    throw error;
  }
  const response = await fetch(uploadUrl, {
    method: "PUT",
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(60_000),
    headers: {
      ...binaryHeaders(accessToken),
      ...(source.headers.get("content-length")
        ? { "content-length": source.headers.get("content-length")! }
        : {}),
    },
    body: source.body,
    duplex: "half",
  } as RequestInit);
  await response.body?.cancel();
  if (!response.ok) {
    throw new Error(`Media upload returned ${response.status}`);
  }
};

const ownerUrn = (profileId: string, isOrg: boolean) =>
  profileId.startsWith("urn:li:")
    ? profileId
    : isOrg
      ? `urn:li:organization:${profileId}`
      : `urn:li:person:${profileId}`;

// ── Profile ─────────────────────────────────────────────────────────────────

const getProfile = (
  socialProviderId: string
): Effect.Effect<LinkedInProfile, ConnectionError, ConnectionStore> =>
  Effect.gen(function* () {
    const store = yield* ConnectionStore;
    const profile =
      yield* store.getSocialProviderWithDecryptedTokens(socialProviderId);
    if (
      !(
        profile?.accessToken &&
        profile.profileId &&
        profile._id === socialProviderId &&
        profile.socialType === "LINKEDIN"
      )
    ) {
      return yield* Effect.fail(profileNotFound(PROVIDER));
    }
    const { accessToken } = yield* ensureFreshCredentials(
      socialProviderId,
      profile
    );
    return {
      id: profile._id,
      profileId: profile.profileId,
      accessToken,
      username: profile.username ?? "",
      targetType: profile.linkedinTargetType ?? "member",
    };
  });

// ── Image upload ──────────────────────────────────────────────────────────────

const uploadImageToLinkedIn = (
  imageUrl: string,
  target: UploadTarget
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    // Step 2: Register upload with LinkedIn.
    const registerRes = yield* writeUpload(
      target,
      "images?action=initializeUpload",
      {
        initializeUploadRequest: {
          owner: target.owner,
        },
      }
    );
    const registration = imageRegistration.safeParse(registerRes.data?.value);
    if (!registration.success) {
      return yield* mediaProcessingError(
        PROVIDER,
        "Invalid image upload instructions"
      );
    }
    const { uploadUrl, image: assetUrn } = registration.data;

    // Step 3: Upload the image binary to LinkedIn.
    yield* Effect.tryPromise({
      try: () => streamMedia(imageUrl, uploadUrl, target),
      catch: (error) =>
        isConnectionError(error)
          ? error
          : mediaProcessingError(PROVIDER, "Image upload failed"),
    });

    return assetUrn;
  });

// ── Document upload ───────────────────────────────────────────────────────────

const uploadDocumentToLinkedIn = (
  documentUrl: string,
  target: UploadTarget
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    const document = yield* Effect.tryPromise({
      try: () => inspectMedia(documentUrl),
      catch: (e) => fromUnknownHttp(PROVIDER, e),
    });
    if (document.size > MAX_DOCUMENT_BYTES) {
      return yield* Effect.fail(
        invalidMedia(PROVIDER, "Document exceeds 100MB")
      );
    }

    const registerRes = yield* writeUpload(
      target,
      "documents?action=initializeUpload",
      {
        initializeUploadRequest: {
          owner: target.owner,
        },
      }
    );
    const registration = documentRegistration.safeParse(
      registerRes.data?.value
    );
    if (!registration.success) {
      return yield* mediaProcessingError(
        PROVIDER,
        "Invalid document upload instructions"
      );
    }
    const { uploadUrl, document: documentUrn } = registration.data;

    yield* Effect.tryPromise({
      try: () => streamMedia(documentUrl, uploadUrl, target),
      catch: (error) =>
        isConnectionError(error)
          ? error
          : mediaProcessingError(PROVIDER, "Document upload failed"),
    });

    return documentUrn;
  });

const waitForDocumentProcessing = (
  documentUrn: string,
  accessToken: string,
  attempt = 0
): Effect.Effect<void, ConnectionError> =>
  Effect.gen(function* () {
    if (attempt >= VIDEO_POLL_MAX_ATTEMPTS) {
      return yield* Effect.fail(mediaProcessingTimeout(PROVIDER));
    }
    const response = yield* Effect.tryPromise({
      try: () =>
        axios.get(
          `https://api.linkedin.com/rest/documents/${encodeURIComponent(documentUrn)}`,
          restOptions(accessToken)
        ),
      catch: (error) => fromUnknownHttp(PROVIDER, error),
    });
    const status = response.data?.status as VideoStatus | undefined;
    if (status === "AVAILABLE") {
      return;
    }
    if (status === "PROCESSING_FAILED") {
      return yield* Effect.fail(
        mediaProcessingError(PROVIDER, "Document processing failed")
      );
    }
    if (status === "PROCESSING" || status === "WAITING_UPLOAD") {
      yield* Effect.sleep(Duration.millis(VIDEO_POLL_INTERVAL_MS));
      return yield* waitForDocumentProcessing(
        documentUrn,
        accessToken,
        attempt + 1
      );
    }
    return yield* Effect.fail(
      mediaProcessingError(
        PROVIDER,
        `Unknown document status: ${String(status)}`
      )
    );
  });

// ── Video upload ──────────────────────────────────────────────────────────────

const validateVideoForLinkedIn = (
  fileSizeBytes: number
): Effect.Effect<void, ConnectionError> => {
  if (fileSizeBytes < MIN_VIDEO_BYTES) {
    return Effect.fail(
      invalidMedia(
        PROVIDER,
        `Video file too small: ${fileSizeBytes} bytes (minimum 75KB)`
      )
    );
  }
  if (fileSizeBytes > MAX_VIDEO_BYTES) {
    return Effect.fail(
      invalidMedia(
        PROVIDER,
        `Video file too large: ${(fileSizeBytes / 1024 / 1024).toFixed(2)}MB (maximum 500MB)`
      )
    );
  }

  // Note: We can't validate video length without decoding, but LinkedIn will
  // reject invalid videos.
  return Effect.void;
};

const uploadVideoToLinkedIn = (
  videoUrl: string,
  thumbnailUrl: string | undefined,
  target: UploadTarget
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    const source = yield* Effect.tryPromise({
      try: () => inspectMedia(videoUrl),
      catch: (e) => fromUnknownHttp(PROVIDER, e),
    });
    yield* validateVideoForLinkedIn(source.size);

    // Step 2: Register upload with LinkedIn.
    const registerRes = yield* writeUpload(
      target,
      "videos?action=initializeUpload",
      {
        initializeUploadRequest: {
          owner: target.owner,
          fileSizeBytes: source.size,
          uploadCaptions: false,
          uploadThumbnail: !!thumbnailUrl,
        },
      }
    );

    const finalizeUploadRequest = yield* Effect.tryPromise({
      try: () =>
        uploadVideoParts(
          registerRes.data?.value,
          source,
          target.beforeWrite,
          thumbnailUrl
        ),
      catch: (error) => fromUnknownHttp(PROVIDER, error),
    });
    // Step 4: Finalize the upload.
    yield* writeUpload(target, "videos?action=finalizeUpload", {
      finalizeUploadRequest,
    });

    return finalizeUploadRequest.video;
  });

// ── Video processing status ────────────────────────────────────────────────────

const checkVideoProcessingStatus = (
  videoUrn: string,
  owner: string,
  accessToken: string
): Effect.Effect<VideoStatus, ConnectionError> => {
  const encodedUrn = encodeURIComponent(videoUrn);
  return Effect.tryPromise({
    try: () =>
      axios.get(
        `https://api.linkedin.com/rest/videos/${encodedUrn}`,
        restOptions(accessToken)
      ),
    catch: (error: unknown) => fromUnknownHttp(PROVIDER, error),
  }).pipe(
    Effect.flatMap(({ data }) =>
      data?.id === videoUrn && data.owner === owner
        ? Effect.succeed(data.status as VideoStatus)
        : Effect.fail(
            mediaProcessingError(PROVIDER, "Video identity or owner mismatch")
          )
    )
  );
};

const waitForVideoProcessing = (
  videoUrn: string,
  owner: string,
  accessToken: string,
  attempt = 0
): Effect.Effect<void, ConnectionError> =>
  Effect.gen(function* () {
    if (attempt >= VIDEO_POLL_MAX_ATTEMPTS) {
      return yield* Effect.fail(mediaProcessingTimeout(PROVIDER));
    }

    const status = yield* checkVideoProcessingStatus(
      videoUrn,
      owner,
      accessToken
    );

    if (status === "AVAILABLE") {
      return;
    }

    if (status === "PROCESSING_FAILED") {
      return yield* Effect.fail(
        mediaProcessingError(PROVIDER, "Video processing failed")
      );
    }

    if (status === "PROCESSING" || status === "WAITING_UPLOAD") {
      yield* Effect.sleep(Duration.millis(VIDEO_POLL_INTERVAL_MS));
      return yield* waitForVideoProcessing(
        videoUrn,
        owner,
        accessToken,
        attempt + 1
      );
    }
    return yield* Effect.fail(
      mediaProcessingError(PROVIDER, `Unknown status: ${status}`)
    );
  });

// ── Post creation ─────────────────────────────────────────────────────────────

function buildLinkedInPostData(
  authorUrn: string,
  text: string,
  media: LinkedInMediaAsset[],
  contentType: PostContentType,
  {
    visibility,
    disableResharing,
    card,
    poll,
    reshareOf,
    mentions,
  }: LinkedInSettings
) {
  const basePost = {
    author: authorUrn,
    commentary: linkedInCommentary(text, mentions),
    visibility,
    distribution: {
      feedDistribution: "MAIN_FEED",
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: disableResharing,
  };

  if (reshareOf) {
    return { ...basePost, reshareContext: { parent: reshareOf } };
  }
  if (poll) {
    return {
      ...basePost,
      content: {
        poll: {
          question: poll.question,
          options: poll.options.map((text) => ({ text })),
          settings: { duration: poll.duration },
        },
      },
    };
  }
  if (card) {
    const image = media[0];
    return {
      ...basePost,
      content: {
        article: {
          source: card.uri,
          title: card.title,
          ...(card.description ? { description: card.description } : {}),
          ...(image ? { thumbnail: image.assetUrn } : {}),
          ...(image?.altText ? { thumbnailAltText: image.altText } : {}),
        },
      },
    };
  }
  switch (contentType) {
    case "TEXT_ONLY":
      return basePost;

    case "SINGLE_IMAGE":
      return {
        ...basePost,
        content: {
          media: {
            ...(media[0].altText ? { altText: media[0].altText } : {}),
            id: media[0]?.assetUrn,
          },
        },
      };

    case "MULTI_IMAGE":
      return {
        ...basePost,
        content: {
          multiImage: {
            images: media.map((m) => ({
              ...(m.altText ? { altText: m.altText } : {}),
              id: m.assetUrn,
            })),
          },
        },
      };

    case "VIDEO":
      return {
        ...basePost,
        content: {
          media: {
            title: media[0]?.title || "Video",
            id: media[0]?.assetUrn,
          },
        },
      };

    case "DOCUMENT":
      return {
        ...basePost,
        content: {
          media: {
            title: media[0]?.title || "Document",
            id: media[0]?.assetUrn,
          },
        },
      };

    default:
      return basePost;
  }
}

const createAndPublishPost = (
  text: string,
  mediaAssets: LinkedInMediaAsset[],
  profile: LinkedInProfile,
  options: LinkedInSettings
): Effect.Effect<{ id: string }, ConnectionError> =>
  Effect.gen(function* () {
    const authorUrn = ownerUrn(
      profile.profileId,
      profile.targetType === "organization"
    );

    // Determine content type based on media.
    let contentType: PostContentType;
    if (mediaAssets.length === 0) {
      contentType = "TEXT_ONLY";
    } else if (mediaAssets[0].type === "VIDEO") {
      contentType = "VIDEO";
    } else if (mediaAssets[0].type === "DOCUMENT") {
      contentType = "DOCUMENT";
    } else if (mediaAssets.length === 1) {
      contentType = "SINGLE_IMAGE";
    } else {
      contentType = "MULTI_IMAGE";
    }

    const postData = buildLinkedInPostData(
      authorUrn,
      text,
      mediaAssets,
      contentType,
      options
    );

    const response = yield* Effect.tryPromise({
      try: () =>
        axios.post(
          "https://api.linkedin.com/rest/posts",
          postData,
          restOptions(profile.accessToken)
        ),
      catch: (error: unknown) => fromUnknownCreate(PROVIDER, error),
    });

    // The new API returns the post ID in the x-restli-id header.
    const postId = linkedInPostId.safeParse(
      response.headers?.["x-restli-id"]
    ).data;
    if (
      response.status !== 201 ||
      !postId ||
      postId === options.reshareOf ||
      (response.data?.visibility !== undefined &&
        response.data.visibility !== options.visibility) ||
      (response.data?.reshareContext?.parent !== undefined &&
        response.data.reshareContext.parent !== options.reshareOf) ||
      (response.data?.id !== undefined && response.data.id !== postId) ||
      (response.data?.author !== undefined &&
        response.data.author !== authorUrn)
    ) {
      return yield* ambiguousPublish(PROVIDER);
    }
    return { id: postId };
  });

// ── Orchestration ─────────────────────────────────────────────────────────────

const publishContent = (
  ctx: PublishContext,
  profile: LinkedInProfile
): Effect.Effect<PostResult, ConnectionError> =>
  Effect.gen(function* () {
    const { content } = ctx;
    const target = {
      postId: content.postId,
      connectionId: profile.id,
      profileId: profile.profileId,
      segmentCount: content.content.length,
    };
    const saved = linkedInUpload(ctx.providerState, target);
    if (
      (Object.keys(ctx.providerState ?? {}).length &&
        !(saved && ctx.persistProviderState)) ||
      content.socialProviderId !== profile.id
    ) {
      return yield* ambiguousPublish(PROVIDER);
    }
    const firstContent = content.content[0];
    if (!firstContent) {
      return yield* Effect.fail(
        invalidMedia(PROVIDER, "No content to publish")
      );
    }

    const settings = content.providerSettings;
    const visibility =
      settings === undefined
        ? "PUBLIC"
        : settings?.type === "LINKEDIN" &&
            settings.socialProviderId === profile.id
          ? settings.settings?.visibility
          : undefined;
    if (!isLinkedInAudience(visibility)) {
      return yield* publishRejected(
        PROVIDER,
        "Missing or invalid LinkedIn visibility"
      );
    }
    const disableResharing =
      settings?.type === "LINKEDIN"
        ? (settings.settings?.disableResharing ?? false)
        : false;
    if (typeof disableResharing !== "boolean") {
      return yield* publishRejected(
        PROVIDER,
        "Invalid LinkedIn resharing policy"
      );
    }
    const isOrg = isLinkedInPage(profile.profileId, profile.targetType);
    const upload = {
      owner: ownerUrn(profile.profileId, isOrg),
      accessToken: profile.accessToken,
      beforeWrite: () => checkPublishAccess(ctx, PROVIDER, profile.profileId),
    };
    const audienceIssue = linkedInAudienceIssue(visibility, isOrg);
    if (audienceIssue) {
      return yield* publishRejected(PROVIDER, audienceIssue);
    }
    if (
      content.content.length !== 1 ||
      firstContent.media.some((item) => !item.url?.trim())
    ) {
      return yield* invalidMedia(
        PROVIDER,
        "Expected one post with resolved attachment URLs"
      );
    }
    const { card, poll, reshareOf, mentions } =
      settings?.type === "LINKEDIN" ? settings.settings : {};
    const issue = linkedInContentIssue(
      { card, poll, reshareOf, mentions },
      firstContent.media,
      firstContent.text
    );
    if (issue) {
      return yield* invalidMedia(PROVIDER, issue.message);
    }
    const check = linkedinRules.validate(firstContent);
    if (!check.valid) {
      return yield* invalidMedia(PROVIDER, check.errors.join(". "));
    }
    const validMedia = getValidMediaUrls(firstContent.media);
    const imageMedia = validMedia.filter(
      (media) => media.mediaType === "IMAGE" && media.url
    );
    const videoMedia = validMedia.filter(
      (media) => media.mediaType === "VIDEO" && media.url
    );
    const documentMedia = validMedia.filter(
      (media) => media.mediaType === "DOCUMENT" && media.url
    );

    if (saved && !videoMedia.length) {
      return yield* ambiguousPublish(PROVIDER);
    }
    let mediaAssets: LinkedInMediaAsset[];
    let videoIntent: Record<string, unknown> | undefined;

    if (videoMedia.length > 0) {
      // Only support one video per post for now.
      const video = videoMedia[0];
      // Only a resolved workspace cover has a key. Preview URLs can be generated automatically.
      if (video.thumbnailBucketKey && !video.thumbnailBucketUrl) {
        return yield* invalidMedia(
          PROVIDER,
          "Missing selected thumbnail image"
        );
      }
      const coverKey = video.thumbnailBucketKey ?? null;
      if (
        saved &&
        (saved.videoKey !== video.bucketKey ||
          saved.coverKey !== coverKey ||
          saved.organization !== isOrg ||
          (saved.disableResharing ?? false) !== disableResharing ||
          saved.visibility !== visibility)
      ) {
        return yield* ambiguousPublish(PROVIDER);
      }
      const assetUrn =
        saved?.video ??
        (yield* uploadVideoToLinkedIn(
          video.url as string,
          video.thumbnailBucketKey ? video.thumbnailBucketUrl : undefined,
          upload
        ));
      const persist = ctx.persistProviderState;
      const state =
        saved ??
        linkedInUpload(
          {
            stage: "linkedin_processing",
            postId: content.postId,
            connectionId: profile.id,
            profileId: profile.profileId,
            organization: isOrg,
            visibility,
            disableResharing,
            videoKey: video.bucketKey,
            coverKey,
            video: assetUrn,
          },
          target
        );
      if (state && !saved) {
        yield* savePublishProgress(PROVIDER, persist, state);
      }
      yield* waitForVideoProcessing(
        assetUrn,
        ownerUrn(profile.profileId, isOrg),
        profile.accessToken
      );
      // A lost create response must never resume from the processing checkpoint.
      if (state) {
        videoIntent = { ...state, stage: "linkedin_creating" };
      }
      mediaAssets = [
        {
          assetUrn,
          type: "VIDEO",
          title: firstContent.title?.trim() || video.altText?.trim() || "Video",
        },
      ];
    } else if (documentMedia.length > 0) {
      // Only support one document per post.
      const doc = documentMedia[0];
      const assetUrn = yield* uploadDocumentToLinkedIn(
        doc.url as string,
        upload
      );
      yield* waitForDocumentProcessing(assetUrn, profile.accessToken);
      mediaAssets = [
        {
          assetUrn,
          type: "DOCUMENT",
          title:
            firstContent.title?.trim() || doc.altText?.trim() || "Document",
        },
      ];
    } else if (imageMedia.length > 0) {
      // Support multiple images.
      const assetUrns = yield* Effect.all(
        imageMedia.map((img) =>
          uploadImageToLinkedIn(img.url as string, upload)
        )
      );
      mediaAssets = assetUrns.map((assetUrn, index) => ({
        assetUrn,
        type: "IMAGE",
        altText: imageMedia[index].altText?.trim(),
      }));
    } else {
      mediaAssets = [];
    }

    if (videoIntent && ctx.persistProviderState) {
      yield* savePublishProgress(
        PROVIDER,
        ctx.persistProviderState,
        videoIntent,
        profile.profileId
      );
    } else {
      yield* requirePublishAccess(ctx, PROVIDER, profile.profileId);
    }
    const postResponse = yield* createAndPublishPost(
      firstContent.text,
      mediaAssets,
      profile,
      { visibility, disableResharing, card, poll, reshareOf, mentions }
    );

    return {
      ...(yield* recordPublication(ctx, {
        platform: "LINKEDIN",
        postId: content.postId,
        connectionId: profile.id,
        profileId: profile.profileId,
        organization: isOrg,
        visibility,
        disableResharing,
        ...(card ? { card } : {}),
        ...(poll ? { poll } : {}),
        ...(reshareOf ? { reshareOf } : {}),
        ...(mentions ? { mentions } : {}),
        remoteId: postResponse.id,
      })),
      postId: content.postId,
      platformId: profile.id,
      postedAt: new Date(),
    } satisfies PostResult;
  });

export const linkedinPublisher: PlatformPublisher = {
  id: "LINKEDIN",
  publish: (ctx: PublishContext) =>
    getProfile(ctx.socialProviderId).pipe(
      Effect.flatMap((profile) => publishContent(ctx, profile))
    ),
};
