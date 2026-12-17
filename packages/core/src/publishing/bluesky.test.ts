import { Schema } from "effect";
import { expect, it } from "vitest";
import { PlatformSettings } from "../domain/post-target";
import { blueskySequenceIssue } from "./bluesky";
import { providerSettingSchema } from "./post";

const decode = Schema.decodeUnknownSync(PlatformSettings);
it.each([
  { languages: undefined, valid: true },
  { languages: ["hi", "en", "pt-BR"], valid: true },
  { languages: ["de", "fr", "it", "es"], valid: false },
  { languages: ["iw", "he"], valid: false },
  { languages: ["english"], valid: false },
  { languages: ["en_US"], valid: false },
  { languages: [], valid: false },
  { languages: [null], valid: false },
])("validates Bluesky languages in both settings contracts $languages", ({
  languages,
  valid,
}) => {
  const values = languages === undefined ? {} : { languages };
  const settings = { platform: "BLUESKY", values };
  const editor = providerSettingSchema.safeParse({
    type: "BLUESKY",
    socialProviderId: "bsky",
    settings: values,
  });
  expect(editor.success).toBe(valid);
  if (valid) {
    expect(decode(settings)).toEqual(settings);
    expect(editor.data?.settings).toEqual(values);
  } else {
    expect(() => decode(settings)).toThrow();
  }
});

it("checks every Bluesky segment using workspace or editor media types", () => {
  const check = (...media: (string | undefined)[]) =>
    blueskySequenceIssue(
      [
        { text: "Root", media: [] },
        { text: "", media },
      ],
      (type) => type
    );
  expect(check("image", "IMAGE", "image", "image")).toBeUndefined();
  expect(check("VIDEO")).toBeUndefined();
  expect(check("image", "video")).toBe(
    "Post 2: Bluesky cannot mix images and video"
  );
  expect(check(...new Array<string>(5).fill("image"))).toContain("at most 4");
  expect(check("video", "VIDEO")).toContain("only one video");
  expect(check(undefined)).toContain("valid image or video");
  expect(check("document")).toContain("valid image or video");
  expect(check()).toContain("Add text or media");
});
