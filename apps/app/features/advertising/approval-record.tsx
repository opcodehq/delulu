import type { BudgetReview } from "@delulu/client";

type RecordFields = Pick<
  NonNullable<BudgetReview["latest"]>,
  | "approvedBy"
  | "approvedAt"
  | "revokedAt"
  | "revokedBy"
  | "expiresAt"
  | "approvalId"
> & { usedAt?: string | null };
export function ApprovalRecord({ row }: { row: RecordFields }) {
  return (
    <>
      <p>
        Approved by {row.approvedBy} on{" "}
        {new Date(row.approvedAt).toLocaleString()}
      </p>
      {row.revokedAt ? (
        <p>
          Revoked by {row.revokedBy} on{" "}
          {new Date(row.revokedAt).toLocaleString()}
        </p>
      ) : row.usedAt ? (
        <p>Used on {new Date(row.usedAt).toLocaleString()}</p>
      ) : (
        <p>Approval deadline · {new Date(row.expiresAt).toLocaleString()}</p>
      )}
      <p>Approval ID · {row.approvalId}</p>
    </>
  );
}
