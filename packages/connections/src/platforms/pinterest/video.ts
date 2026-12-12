import axios from "axios";
import { Effect } from "effect";
import { z } from "zod";
import {
  ambiguousPublish,
  fromUnknownHttp,
  mediaProcessingError,
  PublishContinuation,
} from "../../errors";
import type { PublishContext } from "../../types";
import { maxPolls, pinterestCheckpoint } from "./checkpoint";
import { API_BASE, PROVIDER } from "./constants";

const fieldName = /^[a-zA-Z0-9_-]+$/;
const registration = z.object({
  media_id: z.string().regex(/^\d+$/),
  media_type: z.literal("video"),
  upload_url: z.string().url(),
  upload_parameters: z.record(z.string(), z.string()),
});

// The signed form must end with the file. Stream it with its exact length
// so neither the video nor a second encoded copy is held in memory.
async function uploadVideo(
  videoUrl: string,
  upload: z.infer<typeof registration>
) {
  const url = new URL(upload.upload_url);
  const fields = Object.entries(upload.upload_parameters);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    !fields.length ||
    fields.some(([key]) => !fieldName.test(key) || key === "file")
  ) {
    throw mediaProcessingError(PROVIDER, "Invalid media upload instructions");
  }
  const signal = AbortSignal.timeout(300_000);
  const source = await fetch(videoUrl, { signal });
  const size = Number(source.headers.get("content-length"));
  if (!(source.ok && source.body && Number.isSafeInteger(size)) || size <= 0) {
    await source.body?.cancel();
    throw mediaProcessingError(PROVIDER, "Cannot establish video size");
  }
  const boundary = "pin-" + crypto.randomUUID();
  const encoder = new TextEncoder();
  const prefix = encoder.encode(
    fields
      .map(
        ([name, value]) =>
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
      )
      .join("") +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="video"\r\nContent-Type: application/octet-stream\r\n\r\n`
  );
  const suffix = encoder.encode(`\r\n--${boundary}--\r\n`);
  const reader = source.body.getReader();
  let remaining = size;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(prefix);
    },
    async pull(controller) {
      const chunk = await reader.read();
      if (chunk.done) {
        if (remaining !== 0) {
          throw new Error("Incomplete video");
        }
        controller.enqueue(suffix);
        controller.close();
        return;
      }
      remaining -= chunk.value.length;
      if (remaining < 0) {
        throw new Error("Unexpected video size");
      }
      controller.enqueue(chunk.value);
    },
    cancel() {
      return reader.cancel();
    },
  });
  try {
    const response = await fetch(upload.upload_url, {
      method: "POST",
      signal,
      redirect: "error",
      duplex: "half",
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "content-length": String(prefix.length + size + suffix.length),
      },
      body,
    } as RequestInit);
    await response.body?.cancel();
    if (!response.ok) {
      throw mediaProcessingError(PROVIDER, "Video upload rejected");
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export const preparePinterestVideo = (
  ctx: PublishContext,
  boardId: string,
  videoUrl: string,
  token: string
) =>
  Effect.tryPromise({
    try: async () => {
      const {
        providerState: state = {},
        persistProviderState: save,
        socialProviderId: connectionId,
      } = ctx;
      const saved = pinterestCheckpoint(state);
      if (
        !save ||
        (Object.keys(state).length &&
          (saved?.boardId !== boardId || saved.connectionId !== connectionId))
      ) {
        throw ambiguousPublish(PROVIDER);
      }
      const options = {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 30_000,
        maxRedirects: 0,
      };
      let mediaId = saved?.mediaId;
      if (!mediaId) {
        const response = await axios.post(
          `${API_BASE}/media`,
          { media_type: "video" },
          options
        );
        const upload = registration.safeParse(response.data);
        if (!upload.success) {
          throw mediaProcessingError(PROVIDER, "Incomplete registration");
        }
        await uploadVideo(videoUrl, upload.data);
        mediaId = upload.data.media_id;
      }
      const persist = async (polls: number, creating = false) => {
        try {
          await save({
            pinterestMediaId: mediaId,
            pinterestBoardId: boardId,
            pinterestConnectionId: connectionId,
            pinterestPolls: polls,
            ...(creating ? { pinterestCreating: true } : {}),
          });
        } catch {
          throw ambiguousPublish(PROVIDER);
        }
      };
      if (!saved) {
        await persist(0);
      }
      const { data } = await axios.get(`${API_BASE}/media/${mediaId}`, options);
      if (data?.media_id !== mediaId || data.media_type !== "video") {
        throw mediaProcessingError(PROVIDER, "Unexpected media identity");
      }
      const polls = saved?.polls ?? 0;
      if (data.status === "processing" || data.status === "registered") {
        if (polls + 1 >= maxPolls) {
          throw mediaProcessingError(PROVIDER, "Video processing timed out");
        }
        await persist(polls + 1);
        throw new PublishContinuation({
          provider: PROVIDER,
          code: "PUBLISH_CONTINUATION",
          retryable: true,
          message: "Check Pinterest video status",
          resumeAt: Date.now() + 10_000,
        });
      }
      if (data.status !== "succeeded") {
        throw mediaProcessingError(PROVIDER, "Video processing failed");
      }
      // An expired lease after this write cannot safely repeat the Pin create.
      await persist(polls, true);
      return mediaId;
    },
    catch: (error) => fromUnknownHttp(PROVIDER, error),
  });
