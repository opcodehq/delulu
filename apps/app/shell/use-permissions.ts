"use client";

import { rolePermissions, roleScopeCeiling } from "@delulu/core/domain/auth";
import { useWorkspaceSelection } from "@/shell/providers/workspace";

export function usePermissions() {
  const { workspace } = useWorkspaceSelection();
  const permissions = workspace ? rolePermissions[workspace.role] : undefined;

  return {
    canPublish: permissions?.publishDirect ?? false,
    canCreate: permissions?.createPost ?? false,
    canApprove: permissions?.approve ?? false,
    canManageSocials: permissions?.manageConnections ?? false,
    canManageMembers: permissions?.manageMembers ?? false,
    canViewAccounts: Boolean(
      workspace && roleScopeCeiling[workspace.role].includes("accounts:read")
    ),
    requiresApproval: Boolean(
      permissions?.createPost && !permissions.publishDirect
    ),
    isViewer: !permissions?.createPost,
    isPersonal: workspace?.isPersonal ?? false,
  };
}
