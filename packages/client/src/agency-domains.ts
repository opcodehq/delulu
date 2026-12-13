import { BrandDomainApi } from "@delulu/contracts/brand-domains";
import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { type ApiClientConfig, authenticationClient } from "./client.js";

export type { DomainClaim } from "@delulu/contracts/brand-domains";

export function createBrandDomainClient({
  baseUrl,
  getToken,
}: ApiClientConfig) {
  return Effect.runSync(
    HttpApiClient.make(BrandDomainApi, { baseUrl }).pipe(
      Effect.provide(authenticationClient(getToken)),
      Effect.provide(FetchHttpClient.layer)
    )
  ).brandDomains;
}
export type BrandDomainClient = ReturnType<typeof createBrandDomainClient>;
