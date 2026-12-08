import type { AgencyFundingView } from "@delulu/core/domain/agency-funding";

export interface AgencyFundingFixtureConfig {
  financialAccounts?: { agencyId: string; accountId: string; name: string }[];
  agencyFunding?: Record<string, AgencyFundingView>;
  fundingWrites?: { path: string; body: unknown }[];
  fundingCheckoutFailureCount?: number;
}
const fundingPath =
  /^\/v1\/agency-billing(?:\/([^/]+)(?:\/(checkout(?:\/resume)?|portal))?)?\/?$/;
export function agencyFundingFixture(
  config: AgencyFundingFixtureConfig,
  path: string,
  method: string,
  payload: Record<string, unknown>
): { body: unknown; status: number } | null {
  const match = fundingPath.exec(path);
  if (!match) {
    return null;
  }
  const [, agencyId, action] = match;
  if (!agencyId && method === "GET") {
    return { body: { data: config.financialAccounts ?? [] }, status: 200 };
  }
  const funding = config.agencyFunding?.[agencyId!];
  if (!funding) {
    return {
      body: {
        error: {
          code: "ForbiddenError",
          message: "You do not have financial authority for this agency",
          details: {},
        },
      },
      status: 403,
    };
  }
  if (method === "GET" && !action) {
    return { body: funding, status: 200 };
  }
  if (method === "POST" && action) {
    config.fundingWrites ??= [];
    config.fundingWrites.push({ path, body: payload });
    if (action === "portal") {
      return {
        body: { url: `/__billing-confirmation?agency=${agencyId}&portal=true` },
        status: 200,
      };
    }
    if (funding.operationPending || funding.purgeInProgress) {
      return {
        body: {
          error: {
            code: "ConflictError",
            message: "A billing operation must finish before checkout",
            details: { resource: "billing_account" },
          },
        },
        status: 409,
      };
    }
    config.agencyFunding![agencyId!] = { ...funding, checkoutPending: true };
    if (
      config.fundingCheckoutFailureCount &&
      config.fundingCheckoutFailureCount > 0
    ) {
      config.fundingCheckoutFailureCount--;
      return {
        body: {
          error: {
            code: "ConflictError",
            message:
              "Unable to contact the payment provider. Resume checkout to retry.",
            details: { resource: "checkout" },
          },
        },
        status: 409,
      };
    }
    return {
      body: {
        url: `/__billing-confirmation?agency=${agencyId}`,
        intentId: `intent_${agencyId}`,
      },
      status: 200,
    };
  }
  return {
    body: { message: `Missing funding fixture: ${method} ${path}` },
    status: 501,
  };
}
