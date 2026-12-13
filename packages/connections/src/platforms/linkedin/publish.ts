import {
  isLinkedInPage,
  linkedInAudienceIssue,
} from "@delulu/core/publishing/linkedin";
import { getValidMediaUrls } from "@delulu/core/publishing/post";
import axios from "axios";
import { Duration, Effect } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  fromUnknownCreate,
  fromUnknownHttp,
  invalidMedia,
  mediaProcessingError,
  mediaProcessingTimeout,
  profileNotFound,
  publishRejected,
} from "../../errors";
import { linkedInPostId, recordPublication } from "../../post-receipt";
import { inspectMedia, readMediaRange } from "../../remote-media";
import { ConnectionStore } from "../../services/connection-store";
import { ensureFreshToken } from "../../services/token-service";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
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

type Visibility = "PUBLIC" | "CONNECTIONS";

const binaryHeaders = (accessToken: string) => ({
  Authorization: `Bearer ${accessToken}`,
  "Content-Type": "application/octet-stream",
});

const streamMedia = async (
  sourceUrl: string,
  uploadUrl: string,
  accessToken: string
) => {
  const source = await fetch(sourceUrl);
  if (!(source.ok && source.body)) {
    throw new Error("Media download failed");
  }
  const response = await fetch(uploadUrl, {
    method: "PUT",
    headers: {
      ...binaryHeaders(accessToken),
      ...(source.headers.get("content-length")
        ? { "content-length": source.headers.get("content-length")! }
        : {}),
    },
    body: source.body,
    duplex: "half",
  } as RequestInit);
  if (!response.ok) {
    throw new Error(`Media upload returned ${response.status}`);
  }
  await response.body?.cancel();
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
    return {
      id: profile._id,
      profileId: profile.profileId,
      accessToken: profile.accessToken,
      username: profile.username ?? "",
      targetType: profile.linkedinTargetType ?? "member",
    };
  });

// ── Image upload ──────────────────────────────────────────────────────────────

const uploadImageToLinkedIn = (
  imageUrl: string,
  profileId: string,
  accessToken: string,
  isOrg = false
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    // Step 2: Register upload with LinkedIn.
    const registerRes = yield* Effect.tryPromise({
      try: () =>
        axios.post(
          "https://api.linkedin.com/rest/images?action=initializeUpload",
          {
            initializeUploadRequest: {
              owner: ownerUrn(profileId, isOrg),
            },
          },
          { headers: linkedinHeaders(accessToken) }
        ),
      catch: (e) => fromUnknownHttp(PROVIDER, e),
    });
    const uploadUrl = registerRes.data.value.uploadUrl;
    const assetUrn = registerRes.data.value.image;

    // Step 3: Upload the image binary to LinkedIn.
    yield* Effect.tryPromise({
      try: () => streamMedia(imageUrl, uploadUrl, accessToken),
      catch: () => mediaProcessingError(PROVIDER, "Image upload failed"),
    });

    return assetUrn;
  });

// ── Document upload ───────────────────────────────────────────────────────────

const uploadDocumentToLinkedIn = (
  documentUrl: string,
  profileId: string,
  accessToken: string,
  isOrg = false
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

    const registerRes = yield* Effect.tryPromise({
      try: () =>
        axios.post(
          "https://api.linkedin.com/rest/documents?action=initializeUpload",
          {
            initializeUploadRequest: {
              owner: ownerUrn(profileId, isOrg),
            },
          },
          { headers: linkedinHeaders(accessToken) }
        ),
      catch: (e) => fromUnknownHttp(PROVIDER, e),
    });
    const uploadUrl = registerRes.data.value.uploadUrl;
    const documentUrn = registerRes.data.value.document;

    yield* Effect.tryPromise({
      try: () => streamMedia(documentUrl, uploadUrl, accessToken),
      catch: () => mediaProcessingError(PROVIDER, "Document upload failed"),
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
          { headers: linkedinHeaders(accessToken) }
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
  profileId: string,
  accessToken: string,
  isOrg = false
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    const source = yield* Effect.tryPromise({
      try: () => inspectMedia(videoUrl),
      catch: (e) => fromUnknownHttp(PROVIDER, e),
    });
    yield* validateVideoForLinkedIn(source.size);
    const owner = ownerUrn(profileId, isOrg);

    // Step 2: Register upload with LinkedIn.
    const registerRes = yield* Effect.tryPromise({
      try: () =>
        axios.post(
          "https://api.linkedin.com/rest/videos?action=initializeUpload",
          {
            initializeUploadRequest: {
              owner,
              fileSizeBytes: source.size,
              uploadCaptions: false,
              uploadThumbnail: false,
            },
          },
          { headers: linkedinHeaders(accessToken) }
        ),
      catch: (error) => fromUnknownHttp(PROVIDER, error),
    });

    const uploadInstructions = registerRes.data.value
      .uploadInstructions as Array<{
      uploadUrl?: string;
      firstByte: number;
      lastByte: number;
    }>;
    const assetUrn = registerRes.data.value.video as string;
    const uploadToken = registerRes.data.value.uploadToken;

    if (!uploadInstructions || uploadInstructions.length === 0) {
      return yield* Effect.fail(
        mediaProcessingError(PROVIDER, "No upload instructions returned")
      );
    }

    const uploadedPartIds: string[] = [];
    for (const instruction of uploadInstructions) {
      if (!instruction.uploadUrl) {
        return yield* Effect.fail(
          mediaProcessingError(PROVIDER, "Missing upload URL")
        );
      }
      const chunk = yield* Effect.tryPromise({
        try: () =>
          readMediaRange(videoUrl, instruction.firstByte, instruction.lastByte),
        catch: (e) => fromUnknownHttp(PROVIDER, e),
      });
      const response = yield* Effect.tryPromise({
        try: () =>
          axios.put(instruction.uploadUrl!, chunk, {
            headers: binaryHeaders(accessToken),
          }),
        catch: (e) => fromUnknownHttp(PROVIDER, e),
      });
      if (!response.headers.etag) {
        return yield* Effect.fail(
          mediaProcessingError(PROVIDER, "Missing uploaded part ID")
        );
      }
      uploadedPartIds.push(response.headers.etag);
    }
    // Step 4: Finalize the upload.
    yield* Effect.tryPromise({
      try: () =>
        axios.post(
          "https://api.linkedin.com/rest/videos?action=finalizeUpload",
          {
            finalizeUploadRequest: {
              video: assetUrn,
              uploadToken,
              uploadedPartIds,
            },
          },
          { headers: linkedinHeaders(accessToken) }
        ),
      catch: (error: unknown) => fromUnknownHttp(PROVIDER, error),
    });

    return assetUrn;
  });

// ── Video processing status ────────────────────────────────────────────────────

const checkVideoProcessingStatus = (
  videoUrn: string,
  accessToken: string
): Effect.Effect<VideoStatus, ConnectionError> => {
  const encodedUrn = encodeURIComponent(videoUrn);
  return Effect.tryPromise({
    try: () =>
      axios.get(`https://api.linkedin.com/rest/videos/${encodedUrn}`, {
        headers: linkedinHeaders(accessToken),
      }),
    catch: (error: unknown) => fromUnknownHttp(PROVIDER, error),
  }).pipe(Effect.map((response) => response.data.status as VideoStatus));
};

const waitForVideoProcessing = (
  videoUrn: string,
  accessToken: string,
  attempt = 0
): Effect.Effect<void, ConnectionError> =>
  Effect.gen(function* () {
    if (attempt >= VIDEO_POLL_MAX_ATTEMPTS) {
      return yield* Effect.fail(mediaProcessingTimeout(PROVIDER));
    }

    const status = yield* checkVideoProcessingStatus(videoUrn, accessToken);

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
      return yield* waitForVideoProcessing(videoUrn, accessToken, attempt + 1);
    }
    return yield* Effect.fail(
      mediaProcessingError(PROVIDER, `Unknown status: ${status}`)
    );
  });

// ── Post creation ─────────────────────────────────────────────────────────────

// LinkedIn's "little text format" requires reserved characters to be escaped.
// See: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
const LITTLE_TEXT_RESERVED = /[|{}@[\]()<>#\\*_~]/g;

function escapeLinkedInText(text: string): string {
  return text.replace(LITTLE_TEXT_RESERVED, (char) => `\\${char}`);
}

function buildLinkedInPostData(
  authorUrn: string,
  text: string,
  media: LinkedInMediaAsset[],
  contentType: PostContentType,
  visibility: Visibility
) {
  const basePost = {
    author: authorUrn,
    commentary: escapeLinkedInText(text),
    visibility,
    distribution: {
      feedDistribution: "MAIN_FEED",
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };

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
  visibility: Visibility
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
      visibility
    );

    const response = yield* Effect.tryPromise({
      try: () =>
        axios.post("https://api.linkedin.com/rest/posts", postData, {
          headers: linkedinHeaders(profile.accessToken),
          maxRedirects: 0,
          timeout: 30_000,
        }),
      catch: (error: unknown) => fromUnknownCreate(PROVIDER, error),
    });

    // The new API returns the post ID in the x-restli-id header.
    const postId = linkedInPostId.safeParse(
      response.headers?.["x-restli-id"]
    ).data;
    if (
      response.status !== 201 ||
      !postId ||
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
    if (
      Object.keys(ctx.providerState ?? {}).length ||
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
    if (visibility !== "PUBLIC" && visibility !== "CONNECTIONS") {
      return yield* publishRejected(
        PROVIDER,
        "Missing or invalid LinkedIn visibility"
      );
    }
    const isOrg = isLinkedInPage(profile.profileId, profile.targetType);
    const issue = linkedInAudienceIssue(visibility, isOrg);
    if (issue) {
      return yield* publishRejected(PROVIDER, issue);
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

    let mediaAssets: LinkedInMediaAsset[];

    if (videoMedia.length > 0) {
      // Only support one video per post for now.
      const video = videoMedia[0];
      const assetUrn = yield* uploadVideoToLinkedIn(
        video.url as string,
        profile.profileId,
        profile.accessToken,
        isOrg
      );
      // Wait for video processing to complete before proceeding.
      yield* waitForVideoProcessing(assetUrn, profile.accessToken);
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
        profile.profileId,
        profile.accessToken,
        isOrg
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
          uploadImageToLinkedIn(
            img.url as string,
            profile.profileId,
            profile.accessToken,
            isOrg
          )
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

    const postResponse = yield* createAndPublishPost(
      firstContent.text,
      mediaAssets,
      profile,
      visibility
    );

    return {
      ...(yield* recordPublication(ctx, {
        platform: "LINKEDIN",
        postId: content.postId,
        connectionId: profile.id,
        profileId: profile.profileId,
        organization: isOrg,
        visibility,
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
      Effect.flatMap((profile) =>
        ensureFreshToken(ctx.socialProviderId).pipe(
          Effect.flatMap((accessToken) =>
            publishContent(ctx, { ...profile, accessToken })
          )
        )
      )
    ),
};
