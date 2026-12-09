import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import {
  TranscriptionMediaError,
  validateMediaUrl,
} from "./transcription-media";

const client = new LambdaClient({ maxAttempts: 1 });

export async function resolveInstagramMedia(url: string) {
  const functionName = process.env.INSTAGRAM_RESOLVER_FUNCTION_NAME;
  if (!functionName) {
    throw new TranscriptionMediaError(
      503,
      "Instagram link transcription is not configured"
    );
  }
  const response = await client.send(
    new InvokeCommand({
      FunctionName: functionName,
      Payload: Buffer.from(JSON.stringify({ url })),
    }),
    { abortSignal: AbortSignal.timeout(50_000) }
  );
  if (response.FunctionError || !response.Payload) {
    throw new TranscriptionMediaError(502, "Instagram link resolution failed");
  }
  let result: Record<string, unknown>;
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(response.Payload).toString("utf8")
    );
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("Invalid resolver payload");
    }
    result = payload as Record<string, unknown>;
  } catch {
    throw new TranscriptionMediaError(502, "Instagram link resolution failed");
  }
  if (result.error) {
    const status =
      typeof result.statusCode === "number" &&
      [413, 422, 504].includes(result.statusCode)
        ? result.statusCode
        : 502;
    throw new TranscriptionMediaError(status, String(result.error));
  }
  if (typeof result.videoUrl !== "string") {
    throw new TranscriptionMediaError(
      502,
      "Instagram did not return downloadable media"
    );
  }
  return validateMediaUrl(result.videoUrl).href;
}
