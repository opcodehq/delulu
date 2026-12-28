import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { URL } from "node:url";
import {
  DEFAULT_API_URL,
  OAUTH_SCOPES,
  REDIRECT_URI,
  writeCredentials,
} from "./config.js";
import { createCodeChallenge, createCodeVerifier } from "./pkce.js";

const TRAILING_SLASH = /\/$/;

interface OAuthMetadata {
  authorization_endpoint: string;
  token_endpoint: string;
  device_authorization_endpoint?: string;
  userinfo_endpoint?: string;
}

export interface LoginOptions {
  clientId?: string;
  issuer?: string;
  loopback?: boolean;
  workspaceHint?: string;
  scopes?: string;
  openUrl?: (url: string) => void;
  onChallenge?: (challenge: {
    readonly event: "authorization_required";
    readonly url: string;
    readonly code?: string;
    readonly expiresIn?: number;
  }) => void;
}

const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
const DEVICE_POLL_TIMEOUT_MS = 15_000;
const MAX_CONSECUTIVE_POLL_ERRORS = 8;

export function openBrowser(url: string) {
  const command =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
}

function waitForCallback(state: string) {
  return new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      const requestUrl = new URL(req.url || "/", REDIRECT_URI);
      const code = requestUrl.searchParams.get("code");
      const returnedState = requestUrl.searchParams.get("state");
      const error = requestUrl.searchParams.get("error");

      if (error) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end(`Delulu login failed: ${error}`);
        server.close();
        reject(new Error(error));
        return;
      }

      if (!code || returnedState !== state) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Delulu login failed: invalid OAuth callback.");
        server.close();
        reject(new Error("Invalid OAuth callback"));
        return;
      }

      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("Delulu login complete. You can close this tab.");
      server.close();
      resolve(code);
    });

    server.listen(32_123, "127.0.0.1");
  });
}

async function fetchMetadata(issuer: string) {
  const response = await fetch(
    `${issuer.replace(TRAILING_SLASH, "")}/.well-known/oauth-authorization-server`
  );
  if (!response.ok) {
    throw new Error(`Failed to load OAuth metadata: ${response.status}`);
  }
  return (await response.json()) as OAuthMetadata;
}

const resolveLoginConfig = (options: LoginOptions) => {
  const clientId =
    options.clientId || process.env.DELULU_OAUTH_CLIENT_ID || "delulu-cli";
  const issuer =
    options.issuer || process.env.DELULU_OAUTH_ISSUER || DEFAULT_API_URL;

  if (!clientId) {
    throw new Error(
      "Missing OAuth client id. Pass --client-id or set DELULU_OAUTH_CLIENT_ID."
    );
  }
  if (!issuer) {
    throw new Error(
      "Missing OAuth issuer. Pass --issuer or set DELULU_OAUTH_ISSUER."
    );
  }

  return { clientId, issuer };
};

const storeTokens = async (
  tokenData: {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  },
  input: {
    issuer: string;
    clientId: string;
    metadata: OAuthMetadata;
  }
) => {
  await writeCredentials({
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    expiresAt: tokenData.expires_in
      ? Date.now() + tokenData.expires_in * 1000
      : undefined,
    issuer: input.issuer,
    clientId: input.clientId,
    tokenEndpoint: input.metadata.token_endpoint,
    authorizationEndpoint: input.metadata.authorization_endpoint,
    userinfoEndpoint: input.metadata.userinfo_endpoint,
    scope: tokenData.scope,
  });
};

const sleep = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

const retryAfterMs = (header: string | null): number | null => {
  if (!header) {
    return null;
  }
  const trimmed = header.trim();
  if (!trimmed) {
    return null;
  }
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) {
    return seconds > 0 ? seconds * 1000 : null;
  }
  const retryAt = Date.parse(trimmed);
  if (Number.isFinite(retryAt)) {
    const delta = retryAt - Date.now();
    return delta > 0 ? delta : null;
  }
  return null;
};

async function loginWithDevice(options: LoginOptions) {
  const { clientId, issuer } = resolveLoginConfig(options);
  const metadata = await fetchMetadata(issuer);
  if (!metadata.device_authorization_endpoint) {
    throw new Error(
      "This server does not advertise device authorization. Retry with --loopback."
    );
  }
  const response = await fetch(metadata.device_authorization_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      scope: options.scopes ?? OAUTH_SCOPES,
      resource: process.env.DELULU_API_URL || issuer,
      ...(options.workspaceHint ? { workspace_id: options.workspaceHint } : {}),
    }),
  });
  if (!response.ok) {
    throw new Error(`Could not start device login: ${response.status}`);
  }
  const device = (await response.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete?: string;
    expires_in: number;
    interval: number;
  };
  const verificationUrl =
    device.verification_uri_complete || device.verification_uri;
  options.onChallenge?.({
    event: "authorization_required",
    url: verificationUrl,
    code: device.user_code,
    expiresIn: device.expires_in,
  });
  (options.openUrl ?? openBrowser)(verificationUrl);

  const deadline = Date.now() + device.expires_in * 1000;
  let interval = Math.max(1, device.interval) * 1000;
  let nextDelay = interval;
  let consecutivePollErrors = 0;

  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      break;
    }
    await sleep(Math.min(nextDelay, remaining));
    nextDelay = interval;
    if (Date.now() >= deadline) {
      break;
    }

    let tokenResponse: Response;
    try {
      tokenResponse = await fetch(metadata.token_endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: DEVICE_GRANT_TYPE,
          device_code: device.device_code,
          client_id: clientId,
        }),
        signal: AbortSignal.timeout(DEVICE_POLL_TIMEOUT_MS),
      });
    } catch (cause) {
      consecutivePollErrors += 1;
      if (
        consecutivePollErrors >= MAX_CONSECUTIVE_POLL_ERRORS ||
        Date.now() >= deadline
      ) {
        throw cause;
      }
      continue;
    }

    const tokenData = (await tokenResponse.json().catch(() => null)) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      error?: string;
      error_description?: string;
    } | null;

    if (tokenResponse.ok && tokenData?.access_token) {
      await storeTokens(
        {
          access_token: tokenData.access_token,
          refresh_token: tokenData.refresh_token,
          expires_in: tokenData.expires_in,
          scope: tokenData.scope ?? options.scopes ?? OAUTH_SCOPES,
        },
        { issuer, clientId, metadata }
      );
      return { loggedIn: true as const };
    }

    if (tokenData?.error === "authorization_pending") {
      consecutivePollErrors = 0;
      continue;
    }
    if (tokenData?.error === "slow_down") {
      consecutivePollErrors = 0;
      interval += 5000;
      nextDelay = interval;
      continue;
    }
    if (tokenData?.error && tokenResponse.status < 500) {
      throw new Error(
        tokenData.error_description || tokenData.error || "Device login failed"
      );
    }

    if (
      tokenResponse.status >= 500 ||
      tokenResponse.status === 429 ||
      !tokenData
    ) {
      consecutivePollErrors += 1;
      const retryDelay = retryAfterMs(tokenResponse.headers.get("retry-after"));
      if (retryDelay !== null) {
        if (Date.now() + retryDelay >= deadline) {
          break;
        }
        nextDelay = Math.max(interval, retryDelay);
      }
      if (
        consecutivePollErrors >= MAX_CONSECUTIVE_POLL_ERRORS ||
        Date.now() >= deadline
      ) {
        throw new Error(
          tokenData
            ? `Device login poll failed with network or server error (${tokenResponse.status})`
            : `Device login received an invalid network response (${tokenResponse.status})`
        );
      }
      continue;
    }

    throw new Error("Device login failed");
  }
  throw new Error("Device login expired before authorization completed");
}

async function loginWithLoopback(options: LoginOptions) {
  const { clientId, issuer } = resolveLoginConfig(options);

  const metadata = await fetchMetadata(issuer);
  const verifier = createCodeVerifier();
  const challenge = createCodeChallenge(verifier);
  const state = createCodeVerifier();

  const authorizeUrl = new URL(metadata.authorization_endpoint);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", clientId);
  authorizeUrl.searchParams.set("redirect_uri", REDIRECT_URI);
  authorizeUrl.searchParams.set("scope", options.scopes ?? OAUTH_SCOPES);
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("code_challenge", challenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");

  const callbackPromise = waitForCallback(state);
  (options.openUrl ?? openBrowser)(authorizeUrl.toString());
  options.onChallenge?.({
    event: "authorization_required",
    url: authorizeUrl.toString(),
  });

  const code = await callbackPromise;
  const tokenResponse = await fetch(metadata.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
    }),
  });

  if (!tokenResponse.ok) {
    throw new Error(`Token exchange failed: ${tokenResponse.status}`);
  }

  const tokenData = (await tokenResponse.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };

  await storeTokens(
    { ...tokenData, scope: tokenData.scope ?? options.scopes ?? OAUTH_SCOPES },
    { issuer, clientId, metadata }
  );
  return { loggedIn: true as const };
}

export async function login(options: LoginOptions) {
  return options.loopback
    ? loginWithLoopback(options)
    : loginWithDevice(options);
}
