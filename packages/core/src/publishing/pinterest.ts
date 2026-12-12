import { Schema } from "effect";
import { z } from "zod";

import { isDestinationLink } from "./destination-link";

const boardIdentifier = Schema.String.check(Schema.isPattern(/^\d*$/));
export const PinterestTargetValues = Schema.Struct({
  boardId: Schema.optional(boardIdentifier),
  boardSectionId: Schema.optional(boardIdentifier),
  destinationLink: Schema.optional(
    Schema.String.check(
      Schema.makeFilter(
        (value) =>
          isDestinationLink(value) ||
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
      isDestinationLink,
      "Enter an absolute HTTP(S) destination URL without credentials"
    )
    .optional(),
});
