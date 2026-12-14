import type {
  createGoogleAdsClient,
  GoogleCampaignInventory,
  GoogleConversionInventory,
  GoogleDeliveryInventory,
} from "@delulu/client";
import { ConversionDelivery } from "./conversion-delivery";
import { formatBudget } from "./google-budget";

function Details({
  title,
  context,
  fields,
  children,
}: {
  children?: React.ReactNode;
  title: string;
  context: string;
  fields: readonly (readonly (string | null)[])[];
}) {
  return (
    <article className="space-y-2 border-t pt-3">
      <h3 className="break-words font-medium">{title}</h3>
      <p className="break-words text-sm">{context}</p>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className="break-words font-medium tabular-nums">
              {value ?? "Unavailable"}
            </dd>
          </div>
        ))}
      </dl>
      {children}
    </article>
  );
}

export function GoogleInventory({
  inventory,
  client,
  grantId,
  workspaceId,
  offset,
  pageSize,
}: {
  client: ReturnType<typeof createGoogleAdsClient>;
  grantId: string;
  workspaceId: string;
  inventory:
    | GoogleConversionInventory
    | GoogleCampaignInventory
    | GoogleDeliveryInventory;
  offset: number;
  pageSize: number;
}) {
  const amount = (micros: string | null) =>
    micros === null
      ? "Unavailable"
      : inventory.account.currency + " " + formatBudget(micros);
  const end = offset + pageSize;
  if ("conversionActions" in inventory) {
    return (
      <>
        <p className="text-muted-foreground text-sm">
          Retrieved {new Date(inventory.fetchedAt).toLocaleString()}
        </p>
        {!inventory.conversionActions.length && (
          <p>Google Ads returned no conversion actions.</p>
        )}
        {inventory.conversionActions.slice(offset, end).map((action) => (
          <Details
            context={action.category + " · " + action.type}
            fields={[
              ["Status", action.status],
              ["Owner", action.ownerCustomerId],
              [
                "Primary goal",
                action.primaryForGoal === null
                  ? null
                  : action.primaryForGoal
                    ? "Yes"
                    : "No",
              ],
              ["Counting method", action.countingType],
              ["Attribution model", action.attributionModel],
              ["Click window (days)", action.clickThroughLookbackWindowDays],
              ["View window (days)", action.viewThroughLookbackWindowDays],
            ]}
            key={action.id}
            title={(action.name || "Conversion action") + " · " + action.id}
          >
            {action.type === "UPLOAD_CLICKS" &&
              action.ownerCustomerId === inventory.account.customerId && (
                <ConversionDelivery
                  destination={{
                    provider: "Google Ads",
                    client,
                    selection: {
                      customerId: inventory.account.customerId,
                      grantId,
                      actionId: action.id,
                    },
                  }}
                  workspaceId={workspaceId}
                />
              )}
          </Details>
        ))}
      </>
    );
  }
  const empty =
    "campaigns" in inventory
      ? "campaigns"
      : inventory.kind === "ads"
        ? "ads"
        : "ad groups";
  return (
    <>
      <p className="text-muted-foreground text-sm">
        Retrieved {new Date(inventory.fetchedAt).toLocaleString()}
      </p>
      {!("campaigns" in inventory ? inventory.campaigns : inventory.items)
        .length && <p>Google Ads returned no {empty}.</p>}
      {"campaigns" in inventory
        ? inventory.campaigns
            .slice(offset, end)
            .map(({ id, name, status, channel, biddingStrategy, budget }) => (
              <Details
                context={
                  budget
                    ? (budget.shared === null
                        ? "Budget"
                        : budget.shared
                          ? "Shared budget"
                          : "Individual budget") +
                      " · " +
                      budget.id
                    : "Budget unavailable"
                }
                fields={[
                  ["Status", status],
                  ["Channel", channel],
                  ["Bidding strategy", biddingStrategy],
                  ...(budget
                    ? [
                        ["Budget period", budget.period],
                        ["Daily budget", amount(budget.amountMicros)],
                        ["Total budget", amount(budget.totalAmountMicros)],
                      ]
                    : []),
                ]}
                key={id}
                title={(name || "Campaign") + " · " + id}
              />
            ))
        : inventory.items.slice(offset, end).map((item) => {
            const {
              ad,
              groupId,
              groupName,
              campaignId,
              campaignStatus,
              groupStatus,
            } = item;
            const group = (groupName || "Ad group") + " · " + groupId;
            return (
              <Details
                context={"Campaign " + campaignId + (ad ? " · " + group : "")}
                fields={[
                  ["Campaign status", campaignStatus],
                  ["Ad group status", groupStatus],
                  ...(ad
                    ? [
                        ["Ad status", ad.status],
                        ["Ad type", ad.type],
                        ["Policy approval", ad.approvalStatus],
                        ["Policy review", ad.reviewStatus],
                      ]
                    : [
                        ["Group type", item.groupType],
                        ["CPC bid", amount(item.cpcBidMicros)],
                      ]),
                ]}
                key={groupId + "/" + (ad?.id ?? "")}
                title={ad ? (ad.name || "Ad") + " · " + ad.id : group}
              />
            );
          })}
    </>
  );
}
