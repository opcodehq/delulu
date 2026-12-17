import { Schema } from "effect";

export const AdvertisingDay = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/),
  Schema.makeFilter(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value
  )
);
export const AdvertisingCount = Schema.String.check(
  Schema.isPattern(/^(?:0|[1-9][0-9]*)$/)
);
export const GoogleCustomerId = Schema.String.check(
  Schema.isPattern(/^[1-9][0-9]{0,18}$/)
);
export const advertisingPeriod = {
  breakdown: Schema.optional(Schema.Literal("day")),
  since: AdvertisingDay,
  until: AdvertisingDay,
};
export const googleReportRange = {
  ...advertisingPeriod,
  level: Schema.Literals(["account", "campaign", "adGroup", "ad"]),
};
