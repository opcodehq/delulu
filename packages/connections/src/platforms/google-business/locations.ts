import type { TokenCipher } from "@delulu/core";
import { Schema } from "effect";
import { makeTargetSelection } from "../../target-selection";
import type {
  CallbackContext,
  ConnectionTemporaryStore,
  ConnectionUpsertResult,
} from "../../types";
import { ACCOUNT_MANAGEMENT_API, BUSINESS_INFORMATION_API } from "./constants";

/** A location the user can choose; ineligible ones explain why. */
export interface GoogleBusinessLocation {
  /** Canonical `locations/{id}`; one connection per location. */
  readonly id: string;
  /** `accounts/{id}` through which this user manages the location. */
  readonly account: string;
  readonly title: string;
  readonly address?: string;
  /** Verified and in good standing (Voice of Merchant), so posts go live. */
  readonly eligible: boolean;
}

const Location = Schema.Struct({
  id: Schema.String,
  account: Schema.String,
  title: Schema.String,
  address: Schema.optional(Schema.String),
  eligible: Schema.Boolean,
});
const Selection = Schema.Struct({
  accessToken: Schema.String,
  refreshToken: Schema.String,
  expiresIn: Schema.Number,
  locations: Schema.Array(Location),
});

const ACCOUNT_NAME = /^accounts\/[A-Za-z0-9_-]+$/;
const LOCATION_NAME = /^locations\/[A-Za-z0-9_-]+$/;
const DISCOVERY_TIMEOUT_MS = 15_000;
const MAX_ACCOUNT_PAGES = 5;
const MAX_LOCATION_PAGES = 5;
const MAX_LOCATIONS = 500;
const ACCOUNT_CONCURRENCY = 4;
const LOCATION_READ_MASK = "name,title,storefrontAddress,metadata";

/** HTTP status surfaced so the callback can explain API-access problems. */
export class GoogleBusinessDiscoveryError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GoogleBusinessDiscoveryError";
    this.status = status;
  }
}

interface AccountsResponse {
  readonly accounts?: ReadonlyArray<{ readonly name?: string }>;
  readonly nextPageToken?: string;
}

interface LocationsResponse {
  readonly locations?: ReadonlyArray<{
    readonly name?: string;
    readonly title?: string;
    readonly storefrontAddress?: {
      readonly addressLines?: readonly string[];
      readonly locality?: string;
      readonly administrativeArea?: string;
    };
    readonly metadata?: { readonly hasVoiceOfMerchant?: boolean };
  }>;
  readonly nextPageToken?: string;
}

const getJson = async <T>(
  url: string,
  accessToken: string,
  deadline: number
): Promise<T> => {
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) {
    throw new GoogleBusinessDiscoveryError(504, "Location discovery timed out");
  }
  const response = await fetch(url, {
    redirect: "error",
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(remainingMs),
  });
  if (!response.ok) {
    await response.body?.cancel();
    // Never include the request (it carries the bearer token) in errors.
    throw new GoogleBusinessDiscoveryError(
      response.status,
      `Business Profile discovery failed (${response.status})`
    );
  }
  return (await response.json()) as T;
};

const formatAddress = (
  address: NonNullable<
    NonNullable<LocationsResponse["locations"]>[number]["storefrontAddress"]
  >
): string | undefined => {
  const parts = [
    ...(address.addressLines ?? []),
    address.locality,
    address.administrativeArea,
  ].filter((part): part is string => Boolean(part?.trim()));
  return parts.length > 0 ? parts.join(", ") : undefined;
};

const listAccounts = async (
  accessToken: string,
  deadline: number
): Promise<string[]> => {
  const accounts: string[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_ACCOUNT_PAGES; page += 1) {
    const query = new URLSearchParams({ pageSize: "20" });
    if (pageToken) {
      query.set("pageToken", pageToken);
    }
    const body = await getJson<AccountsResponse>(
      `${ACCOUNT_MANAGEMENT_API}/accounts?${query}`,
      accessToken,
      deadline
    );
    for (const account of body.accounts ?? []) {
      if (account.name && ACCOUNT_NAME.test(account.name)) {
        accounts.push(account.name);
      }
    }
    pageToken = body.nextPageToken;
    if (!pageToken) {
      break;
    }
  }
  return accounts;
};

const listLocations = async (
  account: string,
  accessToken: string,
  deadline: number
): Promise<GoogleBusinessLocation[]> => {
  const locations: GoogleBusinessLocation[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_LOCATION_PAGES; page += 1) {
    const query = new URLSearchParams({
      pageSize: "100",
      readMask: LOCATION_READ_MASK,
    });
    if (pageToken) {
      query.set("pageToken", pageToken);
    }
    const body = await getJson<LocationsResponse>(
      `${BUSINESS_INFORMATION_API}/${account}/locations?${query}`,
      accessToken,
      deadline
    );
    for (const location of body.locations ?? []) {
      if (!(location.name && LOCATION_NAME.test(location.name))) {
        continue;
      }
      const address = location.storefrontAddress
        ? formatAddress(location.storefrontAddress)
        : undefined;
      locations.push({
        id: location.name,
        account,
        title: location.title?.trim() || "Untitled location",
        ...(address ? { address } : {}),
        eligible: location.metadata?.hasVoiceOfMerchant === true,
      });
    }
    pageToken = body.nextPageToken;
    if (!pageToken) {
      break;
    }
  }
  return locations;
};

/**
 * Every location the grant can manage, deduplicated across personal accounts
 * and location groups. Bounded in pages, count and wall time so a large agency
 * cannot stall the OAuth callback.
 */
export async function discoverGoogleBusinessLocations(
  accessToken: string
): Promise<readonly GoogleBusinessLocation[]> {
  const deadline = Date.now() + DISCOVERY_TIMEOUT_MS;
  const accounts = await listAccounts(accessToken, deadline);
  const byId = new Map<string, GoogleBusinessLocation>();
  for (let start = 0; start < accounts.length; start += ACCOUNT_CONCURRENCY) {
    const batch = accounts.slice(start, start + ACCOUNT_CONCURRENCY);
    const results = await Promise.all(
      batch.map((account) => listLocations(account, accessToken, deadline))
    );
    for (const location of results.flat()) {
      const existing = byId.get(location.id);
      // Prefer an account through which the location is eligible to post.
      if (!existing || (location.eligible && !existing.eligible)) {
        byId.set(location.id, location);
      }
    }
    if (byId.size >= MAX_LOCATIONS) {
      break;
    }
  }
  return [...byId.values()]
    .slice(0, MAX_LOCATIONS)
    .sort(
      (left, right) =>
        Number(right.eligible) - Number(left.eligible) ||
        left.title.localeCompare(right.title)
    );
}

const selection = makeTargetSelection({
  prefix: "gbp-locations",
  schema: Selection,
  expiredMessage: "Business Profile location selection expired",
});

export const storeGoogleBusinessLocations = selection.store;

export async function listStoredGoogleBusinessLocations(input: {
  readonly cipher: TokenCipher["Service"];
  readonly userId: string;
  readonly selectionId: string;
  readonly temporaryStore: ConnectionTemporaryStore;
}): Promise<readonly GoogleBusinessLocation[]> {
  const stored = await selection.load(input);
  return stored.locations;
}

/** Persist the chosen location; tokens never leave the encrypted selection. */
export async function connectGoogleBusinessLocation(input: {
  readonly cipher: TokenCipher["Service"];
  readonly userId: string;
  readonly selectionId: string;
  readonly targetId: string;
  readonly temporaryStore: ConnectionTemporaryStore;
  readonly upsert: CallbackContext["upsert"];
}): Promise<
  ConnectionUpsertResult & { readonly name: string; readonly profileId: string }
> {
  const stored = await selection.load(input);
  const location = stored.locations.find(
    (candidate) => candidate.id === input.targetId
  );
  if (!location) {
    throw new Error("Selected Business Profile location is unavailable");
  }
  if (!location.eligible) {
    throw new Error(
      "Only verified Business Profile locations can publish posts"
    );
  }
  const result = await input.upsert({
    socialType: "GOOGLE_BUSINESS",
    accessToken: stored.accessToken,
    refreshToken: stored.refreshToken,
    expiresIn: stored.expiresIn,
    profileId: location.id,
    fullName: location.title,
    metadata: {
      googleBusinessAccount: location.account,
      ...(location.address ? { googleBusinessAddress: location.address } : {}),
    },
  });
  await selection.clear(input);
  return { ...result, name: location.title, profileId: location.id };
}
