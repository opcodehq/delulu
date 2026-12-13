import { Schema } from "effect";
import { expect, it } from "vitest";
import { PlatformSettings } from "../domain/post-target";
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
