import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { useStore } from "@/features/publishing/store";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
const clip =
  "data:video/webm;base64," +
  readFileSync("testing/browser/tests/cover-frames.webm").toString("base64");

for (const other of [null, "YOUTUBE", "LINKEDIN"] as const) {
  const mixed = other !== null;
  test(`TikTok keeps the selected cover frame ${mixed ? "with " + other : "without an image upload"}`, async ({
    page,
  }) => {
    await page.goto("/__twitter");
    await expect(page.getByRole("group", { name: "X format" })).toBeVisible();
    await page.evaluate(
      ({ url, other }) => {
        const state = (
          Reflect.get(window, "composerStore") as typeof useStore
        ).getState();
        state.setSelectedSocialProviders([
          {
            socialId: "connection_tiktok",
            socialType: "TIKTOK",
            name: "Creator",
          },
          ...(other
            ? [
                {
                  socialId: "connection_" + other.toLowerCase(),
                  socialType: other,
                  name: "Channel",
                },
              ]
            : []),
        ]);
        state.setPost((post) => ({
          ...post,
          content: post.content.map((item) => ({
            ...item,
            media: [{ id: "media_video123456", mediaType: "VIDEO", url }],
          })),
        }));
      },
      { url: clip, other }
    );
    const open = page.getByRole("button", { name: "Thumbnail", exact: true });
    await open.click();
    const dialog = page.getByRole("dialog");
    const player = dialog.locator("video");
    await expect
      .poll(() => player.evaluate((node: HTMLVideoElement) => node.readyState))
      .toBeGreaterThanOrEqual(2);
    await player.evaluate((node: HTMLVideoElement) => {
      node.currentTime = 0.75;
    });
    await expect
      .poll(() => player.evaluate((node: HTMLVideoElement) => node.seeking))
      .toBe(false);
    await expect(
      dialog.getByRole("button", { name: "Upload Image" })
    ).toHaveCount(mixed ? 1 : 0);
    await dialog.getByRole("button", { name: "Capture Frame" }).click();
    await expect(dialog).toHaveCount(0);
    const saved = await page.evaluate(
      () =>
        (Reflect.get(window, "composerStore") as typeof useStore).getState()
          .post.content[0]?.media[0]
    );
    await expect(page.getByText("TikTok cover · 750 ms")).toBeVisible();
    expect(saved?.thumbnailTimestamp).toBe(0.75);
    expect(saved?.thumbnailMediaId).toBe(
      mixed ? "media_123456789012" : undefined
    );
    if (!mixed) {
      expect(
        await page.evaluate(() => window.fixtureConfig?.mediaUploadWrites ?? [])
      ).toEqual([]);
    }
    await open.click();
    await expect
      .poll(() => player.evaluate((node: HTMLVideoElement) => node.currentTime))
      .toBe(0.75);
    if (mixed) {
      await dialog.locator('input[type="file"]').setInputFiles({
        name: "custom.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jp1sAAAAASUVORK5CYII=",
          "base64"
        ),
      });
      await dialog.getByRole("button", { name: "Save Thumbnail" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(
        page.getByText("TikTok uses the first frame.")
      ).toBeVisible();
      const replaced = await page.evaluate(
        () =>
          (Reflect.get(window, "composerStore") as typeof useStore).getState()
            .post.content[0]?.media[0]
      );
      expect(replaced?.thumbnailTimestamp).toBeUndefined();
      expect(replaced?.thumbnailMediaId).toBe("media_123456789012");
    } else {
      await player.evaluate((node: HTMLVideoElement) => {
        node.currentTime = 0;
      });
      await dialog.getByRole("button", { name: "Capture Frame" }).click();
      await expect(dialog).toHaveCount(0);
      expect(
        await page.evaluate(
          () =>
            (Reflect.get(window, "composerStore") as typeof useStore).getState()
              .post.content[0]?.media[0]?.thumbnailTimestamp
        )
      ).toBe(0);
      await expect(page.getByText("TikTok cover · 0 ms")).toBeVisible();
    }
  });
}
