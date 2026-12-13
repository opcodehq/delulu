import { roleScopeCeiling } from "@delulu/core/domain/auth";
import type { WorkspaceRole as CoreWorkspaceRole } from "@delulu/core/domain/workspace-member";

export const SCOPE_LABELS: Record<string, string> = {
  "posts:read": "View your posts and drafts",
  "posts:write": "Create, edit, schedule, and publish posts",
  "accounts:read": "View your connected social accounts",
  "accounts:write": "Connect and disconnect social accounts",
  "stats:read": "View your usage and subscription",
  "billing:write": "Start checkout for an eligible workspace",
  "media:write": "Upload and import media",
  "reviews:read": "View approval requests",
  "reviews:write": "Approve or reject posts",
  "members:read": "View workspace members",
  "members:write": "Manage workspace members",
  "webhooks:read": "View webhook events and delivery attempts",
  "webhooks:write":
    "Replay failed webhook deliveries to their original endpoints",
  "apikeys:write": "Create and revoke API keys",
};

export type WorkspaceRole = CoreWorkspaceRole;

export const ROLE_SCOPE_CEILING: Record<WorkspaceRole, readonly string[]> =
  roleScopeCeiling;
