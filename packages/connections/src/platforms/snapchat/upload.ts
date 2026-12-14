import {
  snapchatPartBytes as partSize,
  spotlightLimits,
} from "@delulu/core/publishing/snapchat";
import { z } from "zod";
import { inspectMedia, readMediaRange } from "../../remote-media";
import { api } from "./auth";

const ok = z.object({ request_status: z.literal("SUCCESS") });
const container = ok.extend({
  media_id: z.string().uuid(),
  add_path: z.string(),
  finalize_path: z.string(),
});
const region = /^\/[a-z]{2}$/;
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

function uploadUrl(path: string, profileId: string, mediaId: string) {
  const suffix =
    "/v1/public_profiles/" +
    profileId +
    "/media/" +
    mediaId +
    "/multipart-upload";
  if (!(path.endsWith(suffix) && region.test(path.slice(0, -suffix.length)))) {
    throw new Error("Unexpected Snapchat upload destination");
  }
  return api + path;
}

async function sendPart(
  url: string,
  token: string,
  part?: { number: number; bytes: ArrayBuffer }
) {
  const body = new FormData();
  body.set("action", part ? "ADD" : "FINALIZE");
  if (part) {
    body.set("part_number", String(part.number));
    body.set("file", new Blob([part.bytes]), "spotlight.enc");
  }
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
    headers: { Authorization: "Bearer " + token },
    body,
  });
  if (!response.ok) {
    throw new Error("Snapchat upload failed");
  }
  ok.parse(await response.json());
}

export async function uploadSpotlight(
  profileId: string,
  token: string,
  url: string,
  beforeWrite: () => Promise<void>
) {
  const { size, mimeType } = await inspectMedia(url);
  if (
    size > spotlightLimits.maxFileSize ||
    mimeType.split(";")[0]?.toLowerCase() !== "video/mp4"
  ) {
    return null;
  }
  const raw = crypto.getRandomValues(new Uint8Array(32));
  let iv = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", raw, "AES-CBC", false, [
    "encrypt",
  ]);
  await beforeWrite();
  const response = await fetch(
    api + "/v1/public_profiles/" + profileId + "/media",
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        type: "VIDEO",
        name: "spotlight.mp4",
        key: base64(raw),
        iv: base64(iv),
      }),
    }
  );
  if (!response.ok) {
    throw new Error("Snapchat media creation failed");
  }
  const media = container.parse(await response.json());
  const add = uploadUrl(media.add_path, profileId, media.media_id);
  const finalize = uploadUrl(media.finalize_path, profileId, media.media_id);
  for (let start = 0; start < size; start += partSize) {
    const end = Math.min(size, start + partSize);
    const bytes = await readMediaRange(url, start, end - 1);
    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-CBC", iv },
      key,
      bytes
    );
    // Snap decrypts the concatenated stream. Only the final range keeps Web Crypto padding.
    const part = end === size ? encrypted : encrypted.slice(0, partSize);
    iv = new Uint8Array(part.slice(-16));
    await beforeWrite();
    await sendPart(add, token, { bytes: part, number: 1 + start / partSize });
  }
  await beforeWrite();
  await sendPart(finalize, token);
  return media.media_id;
}
