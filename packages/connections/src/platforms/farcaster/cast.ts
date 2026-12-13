import { z } from "zod";
export const castHash = z.string().regex(/^0x[0-9a-f]{40}$/i);
export const castPermalink = (hash: string) =>
  "https://farcaster.xyz/~/conversations/" + hash;
