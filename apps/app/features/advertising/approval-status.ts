import type { SpendReview } from "@delulu/client";
import { useCallback, useSyncExternalStore } from "react";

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

// No polling. Background tabs can suspend timers, so check again on return.
export function useApprovalStatus(row?: ApprovalState | null) {
  const deadline = row?.status === "approved" ? Date.parse(row.expiresAt) : 0;
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!deadline || deadline <= Date.now()) {
        return () => undefined;
      }
      let timer: number;
      const schedule = () => {
        window.clearTimeout(timer);
        const remaining = deadline - Date.now();
        if (remaining > 0) {
          timer = window.setTimeout(update, Math.min(remaining, 2_147_483_647));
        }
      };
      function update() {
        schedule();
        notify();
      }
      schedule();
      document.addEventListener("visibilitychange", update);
      window.addEventListener("pageshow", update);
      return () => {
        window.clearTimeout(timer);
        document.removeEventListener("visibilitychange", update);
        window.removeEventListener("pageshow", update);
      };
    },
    [deadline]
  );
  return useSyncExternalStore(
    subscribe,
    () => approvalStatus(row),
    () => row?.status
  );
}
