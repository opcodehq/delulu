import type { ChannelMedia } from "./channel-delivery";

const safeExtension = /[^a-z0-9]/gi;
export const channelFilename = (file: Blob, index: number) => {
  const ext =
    file.type.split("/")[1]?.split("+")[0]?.replaceAll(safeExtension, "") ||
    "bin";
  return "attachment-" + (index + 1) + "." + ext;
};
// Bound even a misreported source response before building the multipart request.
export async function downloadChannelFile(media: ChannelMedia) {
  const response = await fetch(media.url, {
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  if (!(response.ok && response.body)) {
    throw new Error("Missing media");
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(media.sizeBytes);
  let offset = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      bytes.set(chunk.value, offset);
      offset += chunk.value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== bytes.length) {
    throw new Error("Media size changed");
  }
  return new Blob([bytes], {
    type: media.mimeType ?? "application/octet-stream",
  });
}
