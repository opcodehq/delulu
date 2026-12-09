import type {
  AgencyCustomerAccessView,
  AgencyCustomerInvitationView,
  AgencyCustomerView,
} from "@delulu/core/domain/agency-customer";
import { FIXTURE_NOW } from "./fixture-time";

export interface AgencyCustomerFixtureConfig {
  customersByAgency?: Record<string, AgencyCustomerView[]>;
  customerAccessByAgency?: Record<string, AgencyCustomerAccessView[]>;
  customerInvitationsByAgency?: Record<string, AgencyCustomerInvitationView[]>;
  customerWrites?: { method: string; path: string; body: unknown }[];
  invitationRecipientDenied?: boolean;
  fundingByAgency?: Record<string, "active" | "unfunded">;
}

const customerPath =
  /^\/v1\/agencies\/([^/]+)\/(customers|customer-access|customer-invitations)(?:\/([^/]+))?$/;
export function agencyCustomerFixture(
  config: AgencyCustomerFixtureConfig,
  path: string,
  method: string,
  payload: Record<string, unknown>
): { body: unknown; status: number } | null {
  const match = customerPath.exec(path);
  const accept =
    path === "/v1/agencies/customer-invitations/accept" && method === "POST";
  if (!(match || accept)) {
    return null;
  }
  if (method !== "GET") {
    config.customerWrites ??= [];
    config.customerWrites.push({ method, path, body: payload });
  }
  if (accept) {
    return config.invitationRecipientDenied
      ? {
          body: {
            error: {
              code: "ForbiddenError",
              message:
                "Sign in with the verified email address this invitation was sent to",
              details: {},
            },
          },
          status: 403,
        }
      : {
          body: { agencyId: "agency_north", accessId: "member_fixtureaccess" },
          status: 200,
        };
  }
  const [, agencyId, resource, id] = match!;
  config.customersByAgency ??= {};
  config.customerAccessByAgency ??= {};
  config.customerInvitationsByAgency ??= {};
  config.customersByAgency[agencyId!] ??= [];
  config.customerAccessByAgency[agencyId!] ??= [];
  config.customerInvitationsByAgency[agencyId!] ??= [];
  const customers = config.customersByAgency[agencyId!]!;
  const grants = config.customerAccessByAgency[agencyId!]!;
  const invitations = config.customerInvitationsByAgency[agencyId!]!;
  if (resource === "customers" && method === "GET") {
    return {
      body: {
        data: customers,
        billingStatus: config.fundingByAgency?.[agencyId!] ?? "unfunded",
      },
      status: 200,
    };
  }
  if (resource === "customer-access" && method === "GET") {
    return { body: { data: grants }, status: 200 };
  }
  if (resource === "customer-invitations" && method === "GET") {
    return { body: { data: invitations }, status: 200 };
  }
  if (resource === "customers" && method === "POST") {
    const created: AgencyCustomerView = {
      id: `workspace_customer${customers.length + 1}`,
      agencyId: agencyId!,
      name: String(payload.name),
      billingAccountId: "billing_account_fixture",
      billingStatus: "unfunded",
    };
    customers.push(created);
    return { body: created, status: 200 };
  }
  if (resource === "customer-invitations" && method === "POST") {
    const invitation: AgencyCustomerInvitationView = {
      id: `invitation_${invitations.length + 1}`,
      email: String(payload.email),
      role: payload.role as AgencyCustomerInvitationView["role"],
      scope: payload.scope as AgencyCustomerInvitationView["scope"],
      workspaceIds: payload.workspaceIds as string[],
      expiresAt: "2027-01-01T00:00:00.000Z",
      revokedAt: null,
      acceptedAt: null,
    };
    invitations.push(invitation);
    return { body: { invitation, token: "a".repeat(64) }, status: 200 };
  }
  if (resource === "customer-invitations" && method === "DELETE") {
    const invitation = invitations.find((item) => item.id === id);
    if (invitation) {
      invitations[invitations.indexOf(invitation)] = {
        ...invitation,
        revokedAt: FIXTURE_NOW,
      };
    }
    return { body: { revoked: true }, status: 200 };
  }
  if (resource === "customer-access" && method === "DELETE") {
    const grant = grants.find((item) => item.id === id);
    if (grant) {
      grants[grants.indexOf(grant)] = { ...grant, revokedAt: FIXTURE_NOW };
    }
    return { body: { revoked: true }, status: 200 };
  }
  return {
    body: { message: `Missing customer fixture: ${method} ${path}` },
    status: 501,
  };
}
