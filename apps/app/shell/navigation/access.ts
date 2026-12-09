import { rolePermissions } from "@delulu/core/domain/auth";
import type { WorkspaceRole } from "@delulu/core/domain/workspace-member";

export const canShowNavigation = (
  role: WorkspaceRole | undefined,
  pathname: string
): boolean =>
  role !== "approver" || pathname === "/posts" || pathname === "/calendar";

export const canShowComposer = (role: WorkspaceRole | undefined): boolean =>
  role !== undefined && rolePermissions[role].createPost;
