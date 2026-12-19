import { z } from "zod";
import { callbackRedirect } from "../../callback-response";
import type { PlatformAuth } from "../../types";
import { API_BASE } from "./constants";

export const signerCredentials = z.object({
  apiKey: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .regex(/^[!-~]+$/),
  signerUuid: z.string().trim().uuid().toLowerCase(),
});
export type SignerCredentials = z.infer<typeof signerCredentials>;

const approvedSigner = z.object({
  status: z.literal("approved"),
  signer_uuid: z.string().uuid().toLowerCase(),
  fid: z.number().int().positive().safe(),
});

export async function verifyFarcasterSigner(credentials: SignerCredentials) {
  const { apiKey, signerUuid } = signerCredentials.parse(credentials);
  const url = new URL(API_BASE + "/signer/");
  url.searchParams.set("signer_uuid", signerUuid);
  const response = await fetch(url, {
    headers: { "x-api-key": apiKey },
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    if ([400, 401, 403, 404].includes(response.status)) {
      return null;
    }
    throw new Error("Signer lookup unavailable");
  }
  const result = approvedSigner.safeParse(await response.json());
  if (!result.success || result.data.signer_uuid !== signerUuid) {
    return null;
  }
  return String(result.data.fid);
}

export const farcasterAuth: PlatformAuth = {
  scopes: [],
  isMultiStep: false,
  getConnectUrl() {
    throw new Error("Use the Farcaster signer connection endpoint");
  },
  handleCallback() {
    return Promise.resolve(
      callbackRedirect("/socials?error=farcaster_signer_required")
    );
  },
};
