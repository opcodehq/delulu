import type {
  ActivateGoogleSearch,
  GoogleSearchChange,
  PauseGoogleSearch,
} from "@delulu/contracts/google-advertising";
import { Effect, Option } from "effect";
import { SqlClient } from "effect/sql";
import type { AdvertisingSession } from "./advertising-session";
import {
  confirmSearchStopped,
  googleAdsFailure,
  updateSearchStatus,
  verifyGoogleAdsCustomer,
} from "./google-ads";
import { checkStart } from "./google-ads-campaign";
import {
  loadDelivery,
  savedSearchPlan,
  searchStatus,
} from "./google-ads-delivery";
import { credentialsFor, recheckAccount } from "./google-ads-grants";
import { confirmSearchConfiguration } from "./google-ads-reconciliation";
import { checkTerms } from "./google-ads-spend";

type Activate = typeof ActivateGoogleSearch.Type;
type Pause = typeof PauseGoogleSearch.Type;
type Change = typeof GoogleSearchChange.Type;
type Command = Activate | Pause;

const replay = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: Command
) {
  const sql = yield* SqlClient.SqlClient;
  const activating = request.action === "ACTIVATE";
  const [row] = yield* sql<{
    matches: boolean;
  }>`SELECT c.revision=${request.revision} AND c.desired_status=${activating ? "ENABLED" : "PAUSED"}
 AND c.requested_by=${input.auth.userId}
 ${activating ? sql`AND a.budget_id=${request.budgetId} AND a.currency=${request.currency} AND a.total_budget_micros::text=${request.totalBudgetMicros}` : sql``} AS matches
 FROM google_ad_campaign_changes c LEFT JOIN google_ad_spend_approvals a USING(workspace_id,approval_id)
 WHERE c.workspace_id=${input.workspaceId} AND c.change_id=${activating ? request.approvalId : request.changeId}`;
  if (row && !row.matches) {
    return yield* googleAdsFailure("conflict");
  }
  return !!row;
});

const claim = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: Command,
  encryptedApp: string
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const { account, record } = yield* loadDelivery(input, request, true);
      if (
        record.campaignId !== request.campaignId ||
        account.encryptedApp !== encryptedApp
      ) {
        return yield* googleAdsFailure("conflict");
      }
      if (yield* replay(input, request)) {
        return false;
      }
      const activate = request.action === "ACTIVATE";
      if (activate) {
        const { plan, previous } = yield* checkTerms(input, request, true);
        if (previous?.status !== "approved") {
          return yield* googleAdsFailure("conflict");
        }
        yield* checkStart(plan.preview.draft, account);
        const consumed =
          yield* sql`UPDATE google_ad_spend_approvals SET used_at=statement_timestamp()
 WHERE workspace_id=${input.workspaceId} AND revision=${request.revision} AND approval_id=${request.approvalId}
 AND approved_by=${input.auth.userId} AND used_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp() RETURNING approval_id`;
        if (!consumed.length) {
          return yield* googleAdsFailure("conflict");
        }
      } else if (
        !["enabled", "activation_uncertain", "pause_uncertain"].includes(
          record.phase
        )
      ) {
        return yield* googleAdsFailure("conflict");
      }
      const changeId = activate ? request.approvalId : request.changeId;
      const created = yield* sql`INSERT INTO google_ad_campaign_changes
 (workspace_id,revision,change_id,approval_id,desired_status,requested_by) VALUES
 (${input.workspaceId},${request.revision},${changeId},${activate ? request.approvalId : null},${activate ? "ENABLED" : "PAUSED"},${input.auth.userId})
 ON CONFLICT DO NOTHING RETURNING change_id`;
      if (!created.length) {
        return yield* googleAdsFailure("conflict");
      }
      yield* sql`UPDATE google_ad_campaigns SET phase=${activate ? "activating" : "pausing"},change_id=${changeId},changed_at=clock_timestamp()
 WHERE workspace_id=${input.workspaceId} AND revision=${request.revision}`;
      return true;
    })
  );
});

const finish = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Change,
  enable: boolean,
  confirmed: boolean
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const pending = enable ? "activating" : "pausing";
      const uncertain = enable ? "activation_uncertain" : "pause_uncertain";
      const rows =
        yield* sql`UPDATE google_ad_campaigns SET phase=${confirmed ? (enable ? "enabled" : "paused") : uncertain},
 confirmed_at=CASE WHEN ${confirmed} THEN clock_timestamp() ELSE confirmed_at END
 WHERE workspace_id=${input.workspaceId} AND revision=${key.revision} AND change_id=${key.changeId}
 AND phase IN (${pending},${uncertain}) RETURNING revision`;
      if (confirmed && rows.length) {
        yield* sql`UPDATE google_ad_campaign_changes SET confirmed_at=clock_timestamp(),confirmed_by=${input.auth.userId}
 WHERE workspace_id=${input.workspaceId} AND change_id=${key.changeId}`;
      }
    })
  );
  return yield* searchStatus(input, key);
});

const change = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: Command | Change
) {
  const { account, record } = yield* loadDelivery(input, request);
  if (
    !record.campaignId ||
    record.campaignId !== request.campaignId ||
    !record.budgetId
  ) {
    return yield* googleAdsFailure("conflict");
  }
  const command = "action" in request ? request : undefined;
  const enable = command
    ? command.action === "ACTIVATE"
    : record.phase === "activation_uncertain";
  const key: Change = {
    customerId: request.customerId,
    grantId: request.grantId,
    revision: request.revision,
    campaignId: request.campaignId,
    changeId: "approvalId" in request ? request.approvalId : request.changeId,
  };
  if (command) {
    if (yield* replay(input, command)) {
      return yield* searchStatus(input, key);
    }
    if (command.action === "ACTIVATE") {
      const { previous } = yield* checkTerms(input, command, false);
      if (previous?.status !== "approved") {
        return yield* googleAdsFailure("conflict");
      }
    }
  } else if (
    record.changeId !== key.changeId ||
    !["activation_uncertain", "pause_uncertain"].includes(record.phase)
  ) {
    return yield* searchStatus(input, key);
  }
  const credentials = yield* credentialsFor(input, account);
  const verified = yield* verifyGoogleAdsCustomer(credentials, account);
  yield* recheckAccount(input, account, verified);
  const receipt = { campaignId: record.campaignId, budgetId: record.budgetId };
  const plan = enable
    ? yield* savedSearchPlan(request, account, record.draft, !command)
    : undefined;
  if (command) {
    if (plan) {
      yield* confirmSearchConfiguration(credentials, plan, receipt);
    }
    if (!(yield* claim(input, command, account.encryptedApp))) {
      return yield* searchStatus(input, key);
    }
  }
  const outcome = yield* Effect.gen(function* () {
    if (command) {
      yield* updateSearchStatus(
        credentials,
        account,
        key.campaignId,
        enable ? "ENABLED" : "PAUSED"
      );
    }
    if (plan) {
      yield* confirmSearchConfiguration(credentials, plan, receipt, "ENABLED");
    } else {
      yield* confirmSearchStopped(credentials, account, key.campaignId);
    }
  }).pipe(Effect.option);
  return yield* finish(input, key, enable, Option.isSome(outcome));
});

export const activateGoogleSearch = (
  input: AdvertisingSession,
  request: Activate
) =>
  request.action === "ACTIVATE"
    ? change(input, request)
    : Effect.fail(googleAdsFailure("invalid"));
export const pauseGoogleSearch = (input: AdvertisingSession, request: Pause) =>
  request.action === "PAUSE"
    ? change(input, request)
    : Effect.fail(googleAdsFailure("invalid"));
export const reconcileGoogleChange = (
  input: AdvertisingSession,
  { customerId, grantId, revision, campaignId, changeId }: Change
) => change(input, { customerId, grantId, revision, campaignId, changeId });
