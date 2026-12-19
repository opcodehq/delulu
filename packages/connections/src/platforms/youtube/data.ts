import { apiError } from "../../errors";
import { PROVIDER } from "./constants";

export async function youtubeData(
  accessToken: string,
  path: "channels" | "videoCategories" | "videos",
  params: Record<string, string>
): Promise<unknown> {
  const url = new URL("https://www.googleapis.com/youtube/v3/" + path);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url.toString(), {
    headers: { authorization: "Bearer " + accessToken },
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw apiError(PROVIDER, response.status);
  }
  return response.json();
}
