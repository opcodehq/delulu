import type { SpendReview } from "@delulu/client";
import { useCallback, useSyncExternalStore } from "react";
import { watchDeadline } from "@/shared/deadline";

export type ApprovalState = Pick<
  NonNullable<SpendReview["latest"]>,
  "status" | "expiresAt" | "approvedAt" | "revokedAt" | "revokedBy"
> & { usedAt?: string | null };

export function validApproval(row: ApprovalState) {
  const approved = Date.parse(row.approvedAt);
  const deadline = Date.parse(row.expiresAt);
  if (!(deadline > approved)) {
    return false;
  }
  if (row.status === "revoked") {
    return (
      !!row.revokedBy &&
      !!row.revokedAt &&
      Number.isFinite(Date.parse(row.revokedAt)) &&
      !row.usedAt
    );
  }
  return (
    !(row.revokedAt || row.revokedBy) &&
    (row.status === "used"
      ? !!row.usedAt && Number.isFinite(Date.parse(row.usedAt))
      : !row.usedAt)
  );
}

export function approvalStatus(row?: ApprovalState | null) {
  if (row?.status === "approved" && !(Date.parse(row.expiresAt) > Date.now())) {
    return "expired";
  }
  return row?.status;
}

export function useApprovalStatus(row?: ApprovalState | null) {
  const deadline = row?.status === "approved" ? Date.parse(row.expiresAt) : 0;
  const subscribe = useCallback(
    (notify: () => void) =>
      deadline && deadline > Date.now()
        ? watchDeadline(deadline, notify)
        : () => undefined,
    [deadline]
  );
  return useSyncExternalStore(
    subscribe,
    () => approvalStatus(row),
    () => row?.status
  );
}
