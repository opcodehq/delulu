import { z } from "zod";

export const uploadUrl = z
  .string()
  .url()
  .refine((value) => {
    if (!URL.canParse(value)) {
      return false;
    }
    const url = new URL(value);
    return (
      url.origin === "https://www.linkedin.com" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      (url.pathname.startsWith("/dms-uploads/") ||
        url.pathname.startsWith("/dms-mpf-uploads/"))
    );
  });

export const imageRegistration = z.object({
  uploadUrl,
  image: z.string().regex(/^urn:li:image:[A-Za-z0-9_-]+$/),
});
export const documentRegistration = z.object({
  uploadUrl,
  document: z.string().regex(/^urn:li:document:[A-Za-z0-9_-]+$/),
});
