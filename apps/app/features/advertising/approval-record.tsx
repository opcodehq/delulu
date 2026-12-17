import { type ApprovalState, useApprovalStatus } from "./approval-status";

type RecordFields = ApprovalState & { approvedBy: string; approvalId: string };
export function ApprovalRecord({
  row,
  amount,
}: {
  row: RecordFields;
  amount: string;
}) {
  const status = useApprovalStatus(row);
  return (
    <>
      <p>
        {amount} · {status}
      </p>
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
