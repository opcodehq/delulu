import { pathToFileURL } from "node:url";

export async function transcribe(
  url,
  {
    endpoint = process.env.DELULU_TRANSCRIPTION_ENDPOINT,
    token = process.env.DELULU_TRANSCRIPTION_TOKEN,
    fetcher = fetch,
  } = {}
) {
  if (!endpoint || !token) {
    throw new Error(
      "Configure DELULU_TRANSCRIPTION_ENDPOINT and a current DELULU_TRANSCRIPTION_TOKEN in the host's secret environment"
    );
  }
  const target = new URL(endpoint);
  if (
    target.protocol !== "https:" ||
    !target.hostname.endsWith(".on.aws") ||
    !target.hostname.includes(".lambda-url.") ||
    target.username ||
    target.password ||
    target.port
  ) {
    throw new Error(
      "The transcription endpoint must be an HTTPS AWS Lambda Function URL"
    );
  }
  if (typeof url !== "string" || !url)
    throw new Error("Provide an Instagram video URL");
  const response = await fetcher(target, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ url }),
    signal: AbortSignal.timeout(200_000),
  });
  if (!response.ok) {
    const messages = {
      400: "Invalid Instagram link. Use a Reel or single-video post URL",
      401: "Your session expired. Refresh the host's transcription session",
      402: "Your transcription quota has been reached",
      413: "This video exceeds the transcription size or duration limit",
      422: "Instagram blocked access or this post is unsupported. Try another public video or upload the file",
      503: "Instagram link transcription has not been configured on the backend",
      504: "Transcription timed out. Try again later",
    };
    throw new Error(
      messages[response.status] ??
        `Transcription failed (HTTP ${response.status})`
    );
  }
  const result = await response.json();
  if (typeof result.text !== "string")
    throw new Error("The backend returned an invalid transcript");
  return result;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await transcribe(process.argv[2]), null, 2));
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Transcription failed"
    );
    process.exitCode = 1;
  }
}
