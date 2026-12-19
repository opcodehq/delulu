import type { OAuthSession } from "@atproto/oauth-client";
import type { MediaType } from "@delulu/core/publishing/post";
import { Effect } from "effect";
import {
  apiError,
  fromUnknownHttp,
  invalidMedia,
  mediaProcessingError,
} from "../../errors";
import { PROVIDER } from "./constants";

const uploadBlob = (media: MediaType, session: OAuthSession) =>
  Effect.tryPromise({
    try: async () => {
      if (!media.url) {
        throw invalidMedia(PROVIDER, "Missing media URL");
      }
      const signal = AbortSignal.timeout(300_000);
      for (let attempt = 0; ; attempt++) {
        const source = await fetch(media.url, { signal });
        const size = Number(source.headers.get("content-length"));
        const type = source.headers
          .get("content-type")
          ?.split(";")[0]
          ?.trim()
          .toLowerCase();
        const video = media.mediaType === "VIDEO";
        if (
          !(source.ok && source.body && type && Number.isSafeInteger(size)) ||
          size <= 0 ||
          size > (video ? 300_000_000 : 2_000_000) ||
          (video ? type !== "video/mp4" : !type.startsWith("image/"))
        ) {
          await source.body?.cancel();
          throw invalidMedia(
            PROVIDER,
            "Expected an image up to 2 MB or an MP4 up to 300 MB"
          );
        }
        const response = await session
          .fetchHandler("/xrpc/com.atproto.repo.uploadBlob", {
            method: "POST",
            body: source.body,
            signal,
            duplex: "half",
            redirect: "manual",
            headers: {
              "content-type": type,
              "content-length": String(size),
            },
          } as RequestInit)
          .catch(async (error) => {
            await source.body?.cancel().catch(() => undefined);
            throw error;
          });
        if (!response.ok) {
          await response.body?.cancel();
          // The SDK caches the nonce but cannot replay a consumed stream.
          if (
            attempt === 0 &&
            response.status === 401 &&
            response.headers.has("dpop-nonce") &&
            response.headers
              .get("www-authenticate")
              ?.includes('error="use_dpop_nonce"')
          ) {
            continue;
          }
          throw apiError(PROVIDER, response.status);
        }
        const { blob } = (await response.json()) as {
          blob?: {
            $type: string;
            ref?: { $link: string };
            size: number;
            mimeType: string;
          };
        };
        if (
          blob?.$type !== "blob" ||
          !blob.ref?.$link ||
          blob.mimeType !== type ||
          blob.size !== size
        ) {
          throw mediaProcessingError(PROVIDER, "Unexpected blob receipt");
        }
        return blob;
      }
    },
    catch: (error) => fromUnknownHttp(PROVIDER, error),
  });

export const mediaEmbed = (media: MediaType[], session: OAuthSession) =>
  Effect.gen(function* () {
    if (!media.length) {
      return;
    }
    if (media[0].mediaType === "VIDEO") {
      return {
        $type: "app.bsky.embed.video",
        video: yield* uploadBlob(media[0], session),
        alt: media[0].altText ?? "",
      };
    }
    const images = yield* Effect.forEach(
      media,
      (item) =>
        uploadBlob(item, session).pipe(
          Effect.map((image) => ({ image, alt: item.altText ?? "" }))
        ),
      { concurrency: 2 }
    );
    return { $type: "app.bsky.embed.images", images };
  });
