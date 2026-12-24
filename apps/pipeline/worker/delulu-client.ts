import { type ApiClient, createApiClient, runEffect } from "@delulu/client";
import type { Env } from "./env.ts";
import { PipelineError } from "./errors.ts";

const TIMEOUT = 25_000;

export const run = <A, E>(effect: Parameters<typeof runEffect<A, E>>[0]) =>
  runEffect(effect, AbortSignal.timeout(TIMEOUT));

/** Errors the Delulu API declares. Any other failure leaves a write uncertain. */
const refusals = new Set([
  "UnauthorizedError",
  "ForbiddenError",
  "NotFoundError",
  "ConflictError",
  "ValidationError",
  "QuotaExceededError",
  "RateLimitedError",
]);
export const refusalMessage = (error: unknown): string | null => {
  if (
    !(
      error instanceof Error &&
      "_tag" in error &&
      refusals.has(String(error._tag))
    )
  ) {
    return null;
  }
  if (error._tag === "UnauthorizedError") {
    return "Your sign-in expired. Try again.";
  }
  const issues =
    "issues" in error && Array.isArray(error.issues)
      ? error.issues.map((issue: { message?: unknown }) => issue.message)
      : [];
  const details = issues.filter((item) => typeof item === "string").join(". ");
  return details || error.message || "Delulu refused this request";
};

/** Client errors can hold the whole request, including the sign-in token. */
export const describe = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : "Unknown error";

const upstream = (error: unknown) =>
  error instanceof PipelineError
    ? error
    : error instanceof Error &&
        "_tag" in error &&
        error._tag === "UnauthorizedError"
      ? new PipelineError(401, "unauthorized", "Sign in to continue")
      : new PipelineError(
          502,
          "delulu_unavailable",
          refusalMessage(error) ?? "Could not reach Delulu. Try again.",
          { cause: error }
        );

export const reading = async <T>(work: Promise<T>) => {
  try {
    return await work;
  } catch (error) {
    throw upstream(error);
  }
};

export const clientFor = (env: Env, token: string): ApiClient =>
  createApiClient({ baseUrl: env.DELULU_API_URL, getToken: () => token });
