import { castIssue } from "@delulu/core/publishing/farcaster";
import type {
  SocialPublishInputType,
  SocialType,
} from "@delulu/core/publishing/post";
import { keys } from "./key";
import { generatePresignedDownloadUrl } from "./r2-presign";

const PRIVATE_HOST = "media.delulu.social";

function isPrivateUrl(url: string | undefined): boolean {
  if (!url) {
    return false;
  }
  try {
    return new URL(url).host === PRIVATE_HOST;
  } catch {
    return false;
  }
}

/** Extract the object key from a media.delulu.social URL (strip leading slash). */
function keyFromUrl(url: string): string | undefined {
  try {
    const pathname = new URL(url).pathname;
    return pathname.startsWith("/") ? pathname.slice(1) : pathname;
  } catch {
    return undefined;
  }
}

/**
 * Replace private media.delulu.social URLs with time-limited presigned R2 URLs.
 * Mutates `input.content[].media[]` in place so upload providers
 * receive publicly fetchable URLs.
 */
export async function resolveMediaUrls(
  input: SocialPublishInputType,
  platform: SocialType | undefined = input.providerSettings?.type
): Promise<void> {
  // Casts embed the URL itself. A signed upload URL would expire on the public post.
  if (platform === "FARCASTER") {
    const cast = input.content[0];
    if (!cast || input.content.length !== 1) {
      throw new Error("Expected one Farcaster cast");
    }
    const issue = castIssue(cast.text, cast.media);
    if (issue) {
      throw new Error(issue);
    }
    await Promise.all(
      cast.media.map(async ({ url }) => {
        if (!(url && isPrivateUrl(url))) {
          return;
        }
        const response = await fetch(url, {
          credentials: "omit",
          redirect: "manual",
          headers: { Range: "bytes=0-0" },
          signal: AbortSignal.timeout(10_000),
        });
        await response.body?.cancel();
        if (
          !(
            response.ok &&
            response.headers
              .get("content-type")
              ?.toLowerCase()
              .startsWith("image/")
          )
        ) {
          throw new Error("Farcaster needs a publicly readable image");
        }
      })
    );
    return;
  }
  const env = keys();
  const {
    R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY,
    R2_BUCKET_NAME,
    R2_ACCOUNT_ID,
  } = env;

  if (
    !(
      R2_ACCESS_KEY_ID &&
      R2_SECRET_ACCESS_KEY &&
      R2_BUCKET_NAME &&
      R2_ACCOUNT_ID
    )
  ) {
    console.log("[resolveMediaUrls] R2 credentials not configured, skipping");
    return;
  }

  const config = {
    accountId: R2_ACCOUNT_ID,
    bucketName: R2_BUCKET_NAME,
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
  };

  const tasks: Promise<void>[] = [];

  for (const content of input.content) {
    for (const media of content.media) {
      // Replace media.url if it points to the private host
      const urlKey =
        media.bucketKey ?? (media.url ? keyFromUrl(media.url) : undefined);
      if (isPrivateUrl(media.url) && urlKey) {
        tasks.push(
          generatePresignedDownloadUrl(config, urlKey).then((presigned) => {
            console.log(`[resolveMediaUrls] Presigned: ${urlKey}`);
            media.url = presigned;
          })
        );
      }

      // Replace media.bucketUrl if it points to the private host
      const bucketUrlKey =
        media.bucketKey ??
        (media.bucketUrl ? keyFromUrl(media.bucketUrl) : undefined);
      if (isPrivateUrl(media.bucketUrl) && bucketUrlKey) {
        tasks.push(
          generatePresignedDownloadUrl(config, bucketUrlKey).then(
            (presigned) => {
              media.bucketUrl = presigned;
            }
          )
        );
      }

      // Replace thumbnailBucketUrl if it points to the private host
      const thumbKey =
        media.thumbnailBucketKey ??
        (media.thumbnailBucketUrl
          ? keyFromUrl(media.thumbnailBucketUrl)
          : undefined);
      if (isPrivateUrl(media.thumbnailBucketUrl) && thumbKey) {
        tasks.push(
          generatePresignedDownloadUrl(config, thumbKey).then((presigned) => {
            console.log(`[resolveMediaUrls] Presigned thumbnail: ${thumbKey}`);
            media.thumbnailBucketUrl = presigned;
          })
        );
      }
    }
  }

  await Promise.all(tasks);
}
