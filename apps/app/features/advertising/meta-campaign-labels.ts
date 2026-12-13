import type { MetaPreview } from "@delulu/client";

type Draft = MetaPreview["draft"];
export const objectives = {
  OUTCOME_TRAFFIC: "Traffic",
  OUTCOME_AWARENESS: "Awareness",
  OUTCOME_ENGAGEMENT: "Engagement",
  OUTCOME_LEADS: "Leads",
  OUTCOME_SALES: "Sales",
  OUTCOME_APP_PROMOTION: "App promotion",
} satisfies Record<Draft["objective"], string>;
export const categories = {
  NONE: "None apply",
  EMPLOYMENT: "Employment",
  HOUSING: "Housing",
  CREDIT: "Credit",
  ISSUES_ELECTIONS_POLITICS: "Social issues, elections or politics",
  ONLINE_GAMBLING_AND_GAMING: "Online gambling and gaming",
  FINANCIAL_PRODUCTS_SERVICES: "Financial products and services",
} satisfies Record<Draft["categories"][number], string>;
