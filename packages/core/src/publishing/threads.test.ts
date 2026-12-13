import { Schema } from "effect";
import { expect, it } from "vitest";
import { PlatformSettings } from "../domain/post-target";
import { providerSettingSchema } from "./post";

it.each([
  [{}, true],
  [
    {
      replyControl: "followers",
      topicTag: "Art in public",
      previewLink: "https://example.test/a?b=1&c=2",
    },
    true,
  ],
  [{ replyControl: "public" }, false],
  [{ topicTag: "😀".repeat(50) }, true],
  [{ topicTag: "😀".repeat(51) }, false],
  [{ topicTag: "Art & design" }, false],
  [{ topicTag: "Art." }, false],
  [{ topicTag: " " }, false],
  [{ previewLink: "https://user:secret@example.test" }, false],
  [{ previewLink: "javascript:alert(1)" }, false],
] as const)("validates Threads publishing settings in both contracts %j", (patch, valid) => {
  const values = { replyControl: "everyone", ...patch };
  expect(Schema.is(PlatformSettings)({ platform: "THREADS", values })).toBe(
    valid
  );
  expect(
    providerSettingSchema.safeParse({
      socialProviderId: "connection_threads",
      type: "THREADS",
      settings: values,
    }).success
  ).toBe(valid);
});
