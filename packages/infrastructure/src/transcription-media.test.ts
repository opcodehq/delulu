import { describe, expect, it, vi } from "vitest";
import {
  downloadTranscriptionMedia,
  MAX_MEDIA_BYTES,
  validateMediaUrl,
} from "./transcription-media";

const media = "https://video.cdninstagram.com/clip.mp4";

describe("bounded Instagram media downloads", () => {
  it("downloads video or audio as a provider-uploadable file", async () => {
    const file = await downloadTranscriptionMedia(
      media,
      vi
        .fn()
        .mockResolvedValue(
          new Response("audio", { headers: { "content-type": "audio/mp4" } })
        )
    );
    expect(file.name).toBe("reel.m4a");
    expect(await file.text()).toBe("audio");
  });

  it.each([
    "http://cdninstagram.com/x",
    "https://cdninstagram.com.attacker.test/x",
    "https://attacker-fbcdn.net/x",
    "https://127.0.0.1/x",
    "https://user:secret@cdninstagram.com/x",
  ])("rejects unsafe media URL %s", (url) => {
    expect(() => validateMediaUrl(url)).toThrow();
  });

  it("validates redirects before following them", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      })
    );
    await expect(
      downloadTranscriptionMedia(media, fetcher)
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("follows CDN redirects and stops redirect loops", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://video.fbcdn.net/clip.mp4" },
        })
      )
      .mockResolvedValueOnce(new Response("video"));
    expect(
      await (await downloadTranscriptionMedia(media, fetcher)).text()
    ).toBe("video");
    const loop = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          new Response(null, { status: 302, headers: { location: media } })
        )
      );
    await expect(downloadTranscriptionMedia(media, loop)).rejects.toMatchObject(
      { statusCode: 502 }
    );
    expect(loop).toHaveBeenCalledTimes(4);
  });

  it("rejects declared oversized responses before reading", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response("video", {
        headers: { "content-length": String(MAX_MEDIA_BYTES + 1) },
      })
    );
    await expect(
      downloadTranscriptionMedia(media, fetcher)
    ).rejects.toMatchObject({ statusCode: 413 });
  });

  it("bounds chunked responses even when content-length lies", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_MEDIA_BYTES));
        controller.enqueue(new Uint8Array(1));
      },
      cancel,
    });
    await expect(
      downloadTranscriptionMedia(
        media,
        vi
          .fn()
          .mockResolvedValue(
            new Response(stream, { headers: { "content-length": "1" } })
          )
      )
    ).rejects.toMatchObject({ statusCode: 413 });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("reports empty media and expired links", async () => {
    await expect(
      downloadTranscriptionMedia(
        media,
        vi.fn().mockResolvedValue(new Response(""))
      )
    ).rejects.toMatchObject({ statusCode: 422 });
    await expect(
      downloadTranscriptionMedia(
        media,
        vi.fn().mockResolvedValue(new Response("expired", { status: 403 }))
      )
    ).rejects.toMatchObject({ statusCode: 502 });
  });
});
