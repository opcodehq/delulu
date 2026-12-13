import {
  AgencyClient,
  AgencyWithDomains,
} from "@/features/agency/agency-client";

export const dynamic = "force-dynamic";

export default function AgencyPage() {
  return process.env.DELULU_BRAND_DOMAINS === "true" ? (
    <AgencyWithDomains />
  ) : (
    <AgencyClient />
  );
}
