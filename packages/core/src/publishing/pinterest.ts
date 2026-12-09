import { Schema } from "effect";
import { z } from "zod";

export const isPinterestDestinationLink = (value: string): boolean => {
  if (!value) {
    return true;
  }
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
};

const boardIdentifier = Schema.String.check(Schema.isPattern(/^\d*$/));
export const PinterestTargetValues = Schema.Struct({
  boardId: Schema.optional(boardIdentifier),
  boardSectionId: Schema.optional(boardIdentifier),
  destinationLink: Schema.optional(
    Schema.String.check(
      Schema.makeFilter(
        (value) =>
          isPinterestDestinationLink(value) ||
          "Enter an absolute HTTP(S) destination URL without credentials"
      )
    )
  ),
});
export const pinterestSettingsSchema = z.object({
  boardId: z.string().regex(/^\d*$/).optional(),
  boardSectionId: z.string().regex(/^\d*$/).optional(),
  destinationLink: z
    .string()
    .refine(
      isPinterestDestinationLink,
      "Enter an absolute HTTP(S) destination URL without credentials"
    )
    .optional(),
});
