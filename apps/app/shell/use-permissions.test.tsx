import type { WorkspaceRole } from "@delulu/core/domain/workspace-member";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePermissions } from "./use-permissions";

const selection = vi.hoisted(() => ({
  workspace: undefined as
    | { role: WorkspaceRole; isPersonal: boolean }
    | undefined,
}));
vi.mock("@/shell/providers/workspace", () => ({
  useWorkspaceSelection: () => selection,
}));
vi.mock("@delulu/auth", () => ({
  useOrganization: () => ({ membership: null }),
}));
afterEach(() => {
  cleanup();
  selection.workspace = undefined;
});

describe("selected workspace permissions", () => {
  it("does not mistake a client approver without a Clerk organization for a personal owner", () => {
    selection.workspace = { role: "approver", isPersonal: false };
    const { result } = renderHook(usePermissions);
    expect(result.current.canCreate).toBe(false);
    expect(result.current.canPublish).toBe(false);
    expect(result.current.canApprove).toBe(true);
    expect(result.current.canManageMembers).toBe(false);
    expect(result.current.canManageSocials).toBe(false);
    expect(result.current.isPersonal).toBe(false);
    expect(result.current.isViewer).toBe(true);
  });

  it("recomputes authority on workspace switches and fails closed during selection", () => {
    selection.workspace = { role: "owner", isPersonal: true };
    const { result, rerender } = renderHook(usePermissions);
    expect(result.current.canPublish).toBe(true);
    selection.workspace = { role: "editor", isPersonal: false };
    rerender();
    expect(result.current.canCreate).toBe(true);
    expect(result.current.canPublish).toBe(false);
    expect(result.current.requiresApproval).toBe(true);
    selection.workspace = { role: "viewer", isPersonal: false };
    rerender();
    expect(result.current.canCreate).toBe(false);
    expect(result.current.canApprove).toBe(false);
    selection.workspace = undefined;
    rerender();
    expect(result.current.canCreate).toBe(false);
    expect(result.current.canPublish).toBe(false);
    expect(result.current.canManageMembers).toBe(false);
  });
});
