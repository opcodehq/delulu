export class MediaSourceChanged extends Error {
  constructor() {
    super("Media changed during upload");
  }
}

// Weak validators cannot establish byte identity across separate reads.
export const strongMediaEtag = /^"[!#-~]{0,512}"$/;
const initialRange = /^bytes 0-0\/([0-9]+)$/;
export interface MediaSource {
  url: string;
  size: number;
  etag?: string;
}

/** Bounded source reads keep large uploads out of the Worker's shared heap. */
export const inspectMedia = async (url: string) => {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(60_000),
    headers: { Range: "bytes=0-0", "Accept-Encoding": "identity" },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Media fetch returned ${response.status}`);
  }
  const range = response.headers.get("content-range");
  const size = Number(
    response.status === 206
      ? initialRange.exec(range ?? "")?.[1]
      : response.status === 200 && !range
        ? response.headers.get("content-length")
        : undefined
  );
  const mimeType =
    response.headers.get("content-type") ?? "application/octet-stream";
  await response.body?.cancel();
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error("Media size is unavailable");
  }
  const etag = response.headers.get("etag");
  return {
    url,
    size,
    mimeType,
    etag: etag && strongMediaEtag.test(etag) ? etag : undefined,
  };
};

export const readMediaRange = async (
  source: MediaSource,
  first: number,
  last: number,
  maximum = 8 * 1024 * 1024
) => {
  const { url, size, etag } = source;
  const length = last - first + 1;
  if (
    !Number.isSafeInteger(first) ||
    first < 0 ||
    last >= size ||
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    length > maximum
  ) {
    throw new Error("Invalid media chunk size");
  }
  const response = await fetch(url, {
    signal: AbortSignal.timeout(60_000),
    headers: {
      ...(etag ? { "If-Match": etag } : {}),
      Range: `bytes=${first}-${last}`,
      "Accept-Encoding": "identity",
    },
  });
  const range = response.headers.get("content-range");
  if (
    response.status === 412 ||
    (response.ok && etag && response.headers.get("etag") !== etag)
  ) {
    await response.body?.cancel();
    throw new MediaSourceChanged();
  }
  if (response.status === 206) {
    if (range !== `bytes ${first}-${last}/${size}`) {
      await response.body?.cancel();
      throw new MediaSourceChanged();
    }
  } else if (
    response.status !== 200 ||
    range ||
    first !== 0 ||
    length !== size ||
    Number(response.headers.get("content-length")) !== size
  ) {
    // Accept origins that ignore Range only for a bounded, complete file.
    await response.body?.cancel();
    throw new Error("Media origin did not honor the requested range");
  }
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("Media response has no body");
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (offset + value.length > length) {
        throw new Error("Media response exceeds requested range");
      }
      bytes.set(value, offset);
      offset += value.length;
    }
    if (offset !== length) {
      throw new Error("Media chunk was truncated");
    }
    return bytes;
  } finally {
    await reader.cancel();
  }
};
