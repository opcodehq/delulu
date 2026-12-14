export const CAST_BYTE_LIMIT = 320;
export const CAST_IMAGE_LIMIT = 2;
const utf8 = new TextEncoder();
export const castBytes = (text: string) => utf8.encode(text).length;

interface Embed {
  readonly mediaType: string;
  readonly url?: string | null;
}

export function castIssue(text: string, media: readonly (Embed | undefined)[]) {
  if (castBytes(text) > CAST_BYTE_LIMIT) {
    return `Farcaster text exceeds ${CAST_BYTE_LIMIT} UTF-8 bytes`;
  }
  if (!(text.trim() || media.length)) {
    return "Add text or an image to your Farcaster cast";
  }
  if (media.length > CAST_IMAGE_LIMIT) {
    return `Farcaster supports at most ${CAST_IMAGE_LIMIT} images`;
  }
  for (const item of media) {
    const url = item?.url && URL.canParse(item.url) && new URL(item.url);
    if (
      item?.mediaType.toLowerCase() !== "image" ||
      !url ||
      url.protocol !== "https:" ||
      url.username ||
      url.password
    ) {
      return "Farcaster requires HTTPS image embeds";
    }
    if (
      url.searchParams.has("X-Amz-Signature") ||
      url.searchParams.has("x-amz-signature")
    ) {
      return "Farcaster requires a lasting image URL without a temporary signature";
    }
  }
}
