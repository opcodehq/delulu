import { Effect } from "effect";
import { type ConnectionError, profileNotFound, tokenExpired } from "../errors";
import { getConnection } from "../registry";
import { ConnectionStore, type SocialProviderTokens } from "./connection-store";

function credentials({
  socialType,
  profileId,
  accessToken,
}: SocialProviderTokens) {
  return { socialType, profileId, accessToken };
}

// Snap issues one-hour tokens. Refresh near expiry so the lock recheck can reuse a rotated token.
const refreshWindow = (platform: string) =>
  platform === "SNAPCHAT" ? 5 * 60 * 1000 : 2 * 60 * 60 * 1000;

/**
 * Return a valid access token for a social provider, refreshing first when it
 * is within the provider refresh window and the platform supports refresh.
 *
 * Centralises what used to be inline per-caller refresh (e.g. TikTok in
 * `social-provider.ts`). Isomorphic: refresh itself is `fetch`-based and lives
 * on `connection.auth.refreshToken`, so this runs on both tRPC and worker.
 */
export const ensureFreshCredentials = (
  socialProviderId: string,
  selected?: SocialProviderTokens
): Effect.Effect<
  ReturnType<typeof credentials>,
  ConnectionError,
  ConnectionStore
> =>
  Effect.gen(function* () {
    const store = yield* ConnectionStore;
    const loadProvider = () =>
      store.getSocialProviderWithDecryptedTokens(socialProviderId);
    const provider = selected ?? (yield* loadProvider());

    if (
      !provider?.accessToken ||
      (selected && selected._id !== socialProviderId)
    ) {
      return yield* Effect.fail(profileNotFound("token-service"));
    }

    const needsRefresh =
      provider.expiresIn !== undefined &&
      provider.expiresIn < Date.now() + refreshWindow(provider.socialType);

    if (!needsRefresh) {
      return credentials(provider);
    }
    if (!provider.refreshToken) {
      return provider.expiresIn !== undefined &&
        provider.expiresIn <= Date.now()
        ? yield* Effect.fail(
            tokenExpired(
              provider.socialType,
              "Access token expired and the account must be reconnected"
            )
          )
        : credentials(provider);
    }

    const refreshCurrentToken = Effect.gen(function* () {
      // Another worker may have completed the refresh while this worker waited
      // for the per-connection lock, so always re-read the durable row.
      const current = yield* loadProvider();
      if (
        !current?.accessToken ||
        (selected &&
          (current._id !== selected._id ||
            current.socialType !== selected.socialType ||
            current.profileId !== selected.profileId ||
            current.googleBusinessAccount !== selected.googleBusinessAccount))
      ) {
        return yield* Effect.fail(profileNotFound("token-service"));
      }
      const stillNeedsRefresh =
        current.expiresIn !== undefined &&
        current.expiresIn < Date.now() + refreshWindow(current.socialType);
      if (!stillNeedsRefresh) {
        return credentials(current);
      }
      if (!current.refreshToken) {
        return current.expiresIn !== undefined &&
          current.expiresIn <= Date.now()
          ? yield* Effect.fail(
              tokenExpired(
                current.socialType,
                "Access token expired and the account must be reconnected"
              )
            )
          : credentials(current);
      }

      const refresh = getConnection(current.socialType).auth.refreshToken;
      if (!refresh) {
        return current.expiresIn !== undefined &&
          current.expiresIn <= Date.now()
          ? yield* Effect.fail(
              tokenExpired(
                current.socialType,
                "Access token expired and the account must be reconnected"
              )
            )
          : credentials(current);
      }
      const refreshed = yield* refresh({
        socialProviderId,
        refreshToken: current.refreshToken,
      });
      yield* store.updateSocialProvider({
        socialProviderId,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        expiresIn: refreshed.expiresIn,
      });
      return { ...credentials(current), accessToken: refreshed.accessToken };
    });

    return yield* store.withTokenRefreshLock
      ? store.withTokenRefreshLock(socialProviderId, refreshCurrentToken)
      : refreshCurrentToken;
  });

export const ensureFreshToken = (socialProviderId: string) =>
  ensureFreshCredentials(socialProviderId).pipe(
    Effect.map(({ accessToken }) => accessToken)
  );
