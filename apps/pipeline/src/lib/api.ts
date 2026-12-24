import { WORKSPACE_HEADER } from "../../shared/session.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

let getToken: (options?: { skipCache?: boolean }) => Promise<string | null> =
  async () => null;
let workspaceId: string | null = null;

/** Set before anything renders that could make a request. */
export const signRequests = (source: typeof getToken) => {
  getToken = source;
};
export const sendAsWorkspace = (id: string) => {
  workspaceId = id;
};

/** Browsers refuse keepalive requests above 64 KB. */
const KEEPALIVE_LIMIT = 60_000;

const request = async <T>(
  method: string,
  path: string,
  body?: unknown,
  retried = false
): Promise<T> => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  let response: Response;
  try {
    const token = await getToken({ skipCache: retried });
    response = await fetch(`/api${path}`, {
      method,
      body: payload,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(workspaceId ? { [WORKSPACE_HEADER]: workspaceId } : {}),
        ...(payload ? { "content-type": "application/json" } : {}),
      },
      // Lets a save finish after the tab closes.
      keepalive:
        method !== "GET" && new Blob([payload ?? ""]).size < KEEPALIVE_LIMIT,
    });
  } catch {
    throw new ApiError(0, "offline", "Could not reach Pipeline");
  }
  // A token can expire on the way, for example as a laptop wakes up.
  if (response.status === 401 && !retried) {
    return request(method, path, body, true);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  const result = (await response.json().catch(() => null)) as {
    error?: { code?: string; message?: string };
  } | null;
  if (!response.ok) {
    throw new ApiError(
      response.status,
      result?.error?.code ?? "unknown",
      result?.error?.message ?? "Something went wrong"
    );
  }
  return result as T;
};

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
  patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, body),
  delete: (path: string) => request<void>("DELETE", path),
};

export const errorMessage = (error: unknown) =>
  error instanceof ApiError ? error.message : "Something went wrong";
