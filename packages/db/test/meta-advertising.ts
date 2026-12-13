import { proposalDatabase } from "./proposal";
export const metaTestDatabase = () => proposalDatabase("meta-advertising");
export const googleAdsTestDatabase = () =>
  proposalDatabase("google-advertising");
