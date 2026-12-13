import { MetaCampaignDraft } from "@delulu/contracts/meta-advertising";
import { Effect, Schema } from "effect";
import { type AdvertisingSession, digest } from "./advertising-session";
import { metaError } from "./meta-advertising";
import { openMetaGrant } from "./meta-advertising-grants";

export const previewMetaCampaign = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: typeof MetaCampaignDraft.Type
) {
  const parsed = yield* Schema.decodeUnknownEffect(MetaCampaignDraft)(request, {
    onExcessProperty: "error",
  }).pipe(Effect.mapError(() => metaError("invalid")));
  const draft = {
    ...parsed,
    categories: [...parsed.categories].sort(),
    categoryCountries: [...parsed.categoryCountries].sort(),
  };
  const { grant, reader, verify, recheck } = yield* openMetaGrant(
    input,
    draft,
    "manage"
  );
  if (grant.currency !== draft.currency) {
    return yield* metaError("invalid");
  }
  const account = yield* verify();
  const fields = yield* reader.validateCampaign(draft);
  yield* recheck();
  const revision = yield* digest(
    JSON.stringify([
      "meta-campaign",
      1,
      input.workspaceId,
      grant.revisionId,
      draft.grantId,
      draft.accountId,
      account.currency,
      account.timeZone,
      fields,
    ])
  );
  return {
    draft,
    revision,
    timeZone: account.timeZone,
    status: fields.status,
    buyingType: fields.buying_type,
    bidStrategy: fields.bid_strategy,
    validationOnly: true as const,
  };
});
