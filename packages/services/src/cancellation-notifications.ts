import { Effect } from "effect";
import type { SqlClient } from "effect/sql";
import type { CancellationImpactView } from "./cancellation";
import type { MessageAudience, MessagingService } from "./messaging";

const html = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

export const makeCancellationNotifications = (
  sql: SqlClient.SqlClient,
  messaging: MessagingService["Service"],
  appBaseUrl: string
) => {
  const refreshRecipients = Effect.fn(
    "CancellationNotifications.refreshRecipients"
  )(function* (accountId: string, requestId: string) {
    yield* sql`DELETE FROM cancellation_recipients WHERE cancellation_request_id = ${requestId}`.pipe(
      Effect.orDie
    );
    yield* sql`WITH financial AS (
      SELECT owner_user_id AS user_id FROM billing_accounts WHERE id = ${accountId} AND owner_user_id IS NOT NULL
      UNION SELECT user_id FROM billing_account_members WHERE billing_account_id = ${accountId} AND role IN ('owner','admin')
    ) INSERT INTO cancellation_recipients (cancellation_request_id, user_id, email, workspace_names, is_payer)
      SELECT ${requestId}, u.id, u.email, ARRAY(SELECT w.name FROM workspaces w WHERE w.billing_account_id = ${accountId} AND w.deleted_at IS NULL ORDER BY w.name), true
      FROM financial f JOIN users u ON u.id = f.user_id WHERE u.email IS NOT NULL`.pipe(
      Effect.orDie
    );
    yield* sql`INSERT INTO cancellation_recipients (cancellation_request_id, user_id, email, workspace_names, is_payer)
      SELECT ${requestId}, u.id, u.email, array_agg(DISTINCT w.name ORDER BY w.name), false
      FROM workspaces w JOIN live_workspace_members m ON m.workspace_id = w.id JOIN users u ON u.id = m.user_id
      WHERE w.billing_account_id = ${accountId} AND w.deleted_at IS NULL AND u.email IS NOT NULL
      GROUP BY u.id, u.email ON CONFLICT (cancellation_request_id, email) DO NOTHING`.pipe(
      Effect.orDie
    );
  });

  const notify = Effect.fn("CancellationNotifications.notify")(
    function* (input: {
      readonly accountId: string;
      readonly requestId: string;
      readonly messageType: string;
      readonly title: string;
      readonly message: string;
      readonly finalReceipt?: boolean;
    }) {
      if (!input.finalReceipt) {
        yield* sql
          .withTransaction(refreshRecipients(input.accountId, input.requestId))
          .pipe(Effect.orDie);
      }
      const requests = yield* sql<{
        scheduledFor: Date | null;
        dataDeletionAt: Date | null;
        impact: CancellationImpactView;
        reason: string;
        agencyId: string | null;
        displayName: string | null;
        supportUrl: string | null;
      }>`SELECT c.scheduled_for, c.data_deletion_at, c.impact, c.reason, a.agency_id, b.display_name, b.support_url
      FROM cancellation_requests c JOIN billing_accounts a ON a.id = c.billing_account_id
      LEFT JOIN brands b ON b.agency_id = a.agency_id AND b.published = true
      WHERE c.id = ${input.requestId} AND c.billing_account_id = ${input.accountId}`.pipe(
        Effect.orDie
      );
      const request = requests[0];
      if (!request) {
        return;
      }
      const recipients = yield* sql<{
        userId: string | null;
        email: string;
        workspaceNames: readonly string[];
        isPayer: boolean;
      }>`SELECT user_id, email, workspace_names, is_payer FROM cancellation_recipients WHERE cancellation_request_id = ${input.requestId}`.pipe(
        Effect.orDie
      );
      const name = request.displayName ?? "Delulu Social";
      const accountUrl = new URL(
        request.agencyId
          ? `/agency/billing?agency=${encodeURIComponent(request.agencyId)}`
          : "/billing",
        appBaseUrl
      ).toString();
      for (const recipient of recipients) {
        if (!recipient.userId) {
          continue;
        }
        const current =
          input.finalReceipt || recipient.isPayer
            ? []
            : yield* sql<{
                id: string;
                name: string;
                posts: string;
              }>`SELECT w.id, w.name, (SELECT count(*)::text FROM posts p WHERE p.workspace_id = w.id) AS posts
        FROM workspaces w JOIN live_workspace_members m ON m.workspace_id = w.id AND m.user_id = ${recipient.userId}
        WHERE w.billing_account_id = ${input.accountId} AND w.deleted_at IS NULL ORDER BY w.name`.pipe(
                Effect.orDie
              );
        const workspaceNames =
          recipient.isPayer || input.finalReceipt
            ? recipient.workspaceNames
            : current.map((row) => row.name);
        if (!recipient.isPayer && workspaceNames.length === 0) {
          continue;
        }
        const posts = recipient.isPayer
          ? request.impact.posts
          : input.finalReceipt
            ? null
            : current.reduce((count, row) => count + Number(row.posts), 0);
        const recoveryUrl = recipient.isPayer ? accountUrl : request.supportUrl;
        const message = recipient.isPayer
          ? input.message
          : input.finalReceipt
            ? "The listed workspaces and their product data have been deleted."
            : "Your agency subscription affects the listed workspaces. Contact your agency about restoring publishing access.";
        const lines = [
          input.title,
          "",
          message,
          "",
          `Access ends: ${request.scheduledFor?.toISOString() ?? "the end of the paid term"}`,
          `Permanent deletion: ${request.dataDeletionAt?.toISOString() ?? "60 days after the paid term"}`,
          `Affected workspaces: ${workspaceNames.length} (${workspaceNames.join(", ") || "None"})`,
          ...(posts === null ? [] : [`Posts: ${posts}`]),
          ...(recipient.isPayer
            ? [`Reason: ${request.reason.replaceAll("_", " ")}`]
            : []),
          ...(recoveryUrl
            ? [
                `${recipient.isPayer ? "Manage subscription" : "Contact your agency"}: ${recoveryUrl}`,
              ]
            : []),
        ];
        const audience: MessageAudience = recipient.isPayer
          ? { kind: "billing_account", billingAccountId: input.accountId }
          : input.finalReceipt
            ? {
                kind: "cancellation_receipt",
                billingAccountId: input.accountId,
                requestId: input.requestId,
              }
            : {
                kind: "workspace",
                billingAccountId: input.accountId,
                workspaceIds: current.map((row) => row.id),
              };
        yield* messaging.sendTransactional({
          userId: recipient.userId,
          email: recipient.email,
          messageType: input.messageType,
          subject: `${name}: ${input.title}`,
          text: lines.join("\n"),
          html: `<h1>${html(input.title)}</h1><p>${html(name)}</p>${lines
            .slice(2)
            .map((line) => `<p>${html(line)}</p>`)
            .join("")}`,
          replyTo: "notify@delulu.social",
          idempotencyKey: `${input.messageType}:${input.requestId}:${recipient.email}`,
          metadata: {
            billingAccountId: input.accountId,
            cancellationRequestId: input.requestId,
          },
          audience,
        });
      }
    }
  );
  return { refreshRecipients, notify };
};
