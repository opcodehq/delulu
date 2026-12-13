import { GoogleCustomerId } from "@delulu/core/domain/advertising";
import { Effect, Redacted, Schema } from "effect";
import { advertisingJson } from "./advertising-http";

export interface GoogleAdsCredentials {
  readonly developerToken: Redacted.Redacted<string>;
  readonly accessToken: Redacted.Redacted<string>;
}
export interface GoogleAdsRoute {
  readonly customerId: string;
  readonly loginCustomerId: string | null;
}
export class GoogleAdsError extends Schema.TaggedError<GoogleAdsError>()(
  "GoogleAdsError",
  {
    reason: Schema.Literals([
      "invalid",
      "denied",
      "unavailable",
      "conflict",
      "expired",
      "uncertain",
    ]),
  }
) {}
export const googleAdsFailure = (reason: GoogleAdsError["reason"]) =>
  new GoogleAdsError({ reason });
export const googleAdsId = GoogleCustomerId;
export const googlePageToken = Schema.String.check(
  Schema.isPattern(/^[!-~]{1,4096}$/)
);
const resource = Schema.String.check(
  Schema.isPattern(/^customers\/[1-9][0-9]{0,18}$/)
);
const metadata = {
  id: googleAdsId,
  descriptiveName: Schema.optional(Schema.String),
  currencyCode: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
  timeZone: Schema.NonEmptyString,
  manager: Schema.Boolean,
  testAccount: Schema.Boolean,
  status: Schema.NonEmptyString,
};
const customer = Schema.Struct({ ...metadata, resourceName: resource });
const client = Schema.Struct({
  ...metadata,
  clientCustomer: resource,
  level: Schema.String.check(Schema.isPattern(/^[1-9][0-9]*$/)),
});
const roots = Schema.Struct({
  resourceNames: Schema.optional(Schema.Array(resource)),
});
export function googlePage<T extends Schema.Top>(row: T) {
  return Schema.Struct({
    results: Schema.optional(
      Schema.Array(row).check(Schema.isMaxLength(10_000))
    ),
    nextPageToken: Schema.optional(googlePageToken),
  });
}
const profilePage = googlePage(Schema.Struct({ customer }));
const clients = googlePage(Schema.Struct({ customerClient: client }));
const fields = [
  "id",
  "descriptive_name",
  "currency_code",
  "time_zone",
  "status",
  "manager",
  "test_account",
];
const profileQuery =
  "SELECT customer.resource_name, " +
  fields.map((f) => "customer." + f).join(", ") +
  " FROM customer";
const hierarchyQuery =
  "SELECT customer_client.client_customer, customer_client.level, " +
  fields.map((f) => "customer_client." + f).join(", ") +
  " FROM customer_client WHERE customer_client.level > 0";

function request<S extends Schema.Decoder<unknown, never>>(
  credentials: GoogleAdsCredentials,
  path: string,
  schema: S,
  post?: { loginCustomerId: string | null; body: object }
) {
  const headers: Record<string, string> = {
    authorization: "Bearer " + Redacted.value(credentials.accessToken),
    "developer-token": Redacted.value(credentials.developerToken),
  };
  if (post) {
    headers["content-type"] = "application/json";
    if (post.loginCustomerId) {
      headers["login-customer-id"] = post.loginCustomerId;
    }
  }
  return advertisingJson(
    new URL("https://googleads.googleapis.com/v26/" + path),
    {
      headers,
      ...(post
        ? {
            method: "POST",
            body: JSON.stringify(post.body),
          }
        : { method: "GET" }),
    },
    schema,
    8 * 1024 * 1024,
    "invalid"
  ).pipe(Effect.mapError(googleAdsFailure));
}

export const directGoogleAdsCustomers = Effect.fn("GoogleAds.direct")(
  function* (credentials: GoogleAdsCredentials) {
    const response = yield* request(
      credentials,
      "customers:listAccessibleCustomers",
      roots
    );
    return [
      ...new Set(
        (response.resourceNames ?? []).map((r) => r.slice("customers/".length))
      ),
    ];
  }
);

function project(
  row: typeof customer.Type | typeof client.Type,
  loginCustomerId: string | null
) {
  return {
    customerId: row.id,
    loginCustomerId,
    name: row.descriptiveName ?? null,
    currency: row.currencyCode,
    timeZone: row.timeZone,
    manager: row.manager,
    testAccount: row.testAccount,
    status: row.status,
  };
}

function search<S extends Schema.Decoder<unknown, never>>(
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute,
  schema: S,
  query: string,
  pageToken?: string
) {
  return request(
    credentials,
    "customers/" + route.customerId + "/googleAds:search",
    schema,
    { body: { query, pageToken }, loginCustomerId: route.loginCustomerId }
  );
}

const profile = Effect.fn("GoogleAds.profile")(function* (
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute
) {
  const response = yield* search(credentials, route, profilePage, profileQuery);
  const row = response.results?.[0]?.customer;
  if (
    !row ||
    response.results?.length !== 1 ||
    response.nextPageToken ||
    row.id !== route.customerId ||
    row.resourceName !== "customers/" + route.customerId
  ) {
    return yield* googleAdsFailure("invalid");
  }
  return project(row, route.loginCustomerId);
});

export const describeGoogleAdsRoot = Effect.fn("GoogleAds.root")(function* (
  credentials: GoogleAdsCredentials,
  customerId: string
) {
  if (!Schema.is(googleAdsId)(customerId)) {
    return yield* googleAdsFailure("invalid");
  }
  const accessible = yield* directGoogleAdsCustomers(credentials);
  if (!accessible.includes(customerId)) {
    return yield* googleAdsFailure("denied");
  }
  return yield* profile(credentials, { customerId, loginCustomerId: null });
});

const descendants = Effect.fn("GoogleAds.descendants")(function* (
  credentials: GoogleAdsCredentials,
  rootId: string,
  after?: string,
  selected?: string
) {
  if (after !== undefined && !Schema.is(googlePageToken)(after)) {
    return yield* googleAdsFailure("invalid");
  }
  const root = yield* describeGoogleAdsRoot(credentials, rootId);
  if (!root.manager || root.status !== "ENABLED") {
    return yield* googleAdsFailure("denied");
  }
  const query =
    hierarchyQuery +
    (selected ? " AND customer_client.id = " + selected : "") +
    " ORDER BY customer_client.id";
  const page = yield* search(
    credentials,
    { customerId: rootId, loginCustomerId: rootId },
    clients,
    query,
    after
  );
  if (page.nextPageToken && (selected || after === page.nextPageToken)) {
    return yield* googleAdsFailure("invalid");
  }
  const seen = new Set<string>();
  const accounts = [];
  for (const { customerClient: row } of page.results ?? []) {
    if (
      seen.has(row.id) ||
      row.id === rootId ||
      row.testAccount !== root.testAccount ||
      row.clientCustomer !== "customers/" + row.id ||
      (selected && selected !== row.id)
    ) {
      return yield* googleAdsFailure("invalid");
    }
    seen.add(row.id);
    accounts.push({ ...project(row, rootId), level: row.level });
  }
  return { accounts, nextPageToken: page.nextPageToken ?? null };
});

export function managedGoogleAdsCustomers(
  credentials: GoogleAdsCredentials,
  rootId: string,
  after?: string
) {
  return descendants(credentials, rootId, after);
}

export const verifyGoogleAdsCustomer = Effect.fn("GoogleAds.verify")(function* (
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute
) {
  const { customerId, loginCustomerId } = route;
  if (!Schema.is(googleAdsId)(customerId) || loginCustomerId === customerId) {
    return yield* googleAdsFailure("invalid");
  }
  if (loginCustomerId === null) {
    const account = yield* describeGoogleAdsRoot(credentials, customerId);
    if (account.manager || account.status !== "ENABLED") {
      return yield* googleAdsFailure("denied");
    }
    return account;
  }
  const page = yield* descendants(
    credentials,
    loginCustomerId,
    undefined,
    customerId
  );
  const child = page.accounts[0];
  if (!child || child.manager || child.status !== "ENABLED") {
    return yield* googleAdsFailure("denied");
  }
  const account = yield* profile(credentials, route);
  if (
    account.manager ||
    account.status !== "ENABLED" ||
    child.currency !== account.currency ||
    child.timeZone !== account.timeZone ||
    child.testAccount !== account.testAccount
  ) {
    return yield* googleAdsFailure("denied");
  }
  return account;
});

// Keep account verification and the subsequent read on the same login route.
export function readGoogleAdsPage<
  S extends Schema.Decoder<
    { readonly nextPageToken?: string | undefined },
    never
  >,
>(
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute,
  schema: S,
  query: string,
  pageToken?: string
) {
  return Effect.gen(function* () {
    if (pageToken !== undefined && !Schema.is(googlePageToken)(pageToken)) {
      return yield* googleAdsFailure("invalid");
    }
    const account = yield* verifyGoogleAdsCustomer(credentials, route);
    const page = yield* search(credentials, account, schema, query, pageToken);
    if (page.nextPageToken && page.nextPageToken === pageToken) {
      return yield* googleAdsFailure("invalid");
    }
    return { account, page };
  });
}

// Validation has no successful mutation results. Never allow a caller to
// supply the request envelope, execution mode or partial-failure setting.
export const validateGoogleAdsOperations = Effect.fnUntraced(function* (
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute,
  operations: readonly object[]
) {
  if (
    !Schema.is(googleAdsId)(route.customerId) ||
    (route.loginCustomerId !== null &&
      !Schema.is(googleAdsId)(route.loginCustomerId)) ||
    operations.length === 0
  ) {
    return yield* googleAdsFailure("invalid");
  }
  const result = yield* request(
    credentials,
    "customers/" + route.customerId + "/googleAds:mutate",
    Schema.Record(Schema.String, Schema.Unknown),
    {
      loginCustomerId: route.loginCustomerId,
      body: {
        mutateOperations: operations,
        validateOnly: true,
        partialFailure: false,
      },
    }
  );
  for (const [key, value] of Object.entries(result)) {
    if (
      key !== "mutateOperationResponses" ||
      !Array.isArray(value) ||
      value.length
    ) {
      return yield* googleAdsFailure("invalid");
    }
  }
});

export { search as searchGoogleAds };
const mutationReceipt = Schema.Struct({
  mutateOperationResponses: Schema.Array(
    Schema.Record(
      Schema.String,
      Schema.Struct({ resourceName: Schema.NonEmptyString })
    )
  ),
  partialFailureError: Schema.optional(Schema.Unknown),
});
export function resourceId(resourceName: string | undefined, base: string) {
  if (!resourceName?.startsWith(base)) {
    return;
  }
  const id = resourceName.slice(base.length);
  return Schema.is(googleAdsId)(id) ? id : undefined;
}
export const sendPausedSearch = Effect.fnUntraced(function* (
  credentials: GoogleAdsCredentials,
  plan: import("./google-ads-campaign").SearchPlan
) {
  const { draft, loginCustomerId } = plan.preview;
  const base = "customers/" + draft.customerId;
  const result = yield* request(
    credentials,
    base + "/googleAds:mutate",
    mutationReceipt,
    {
      loginCustomerId,
      body: {
        mutateOperations: plan.operations,
        validateOnly: false,
        partialFailure: false,
      },
    }
  );
  const responses = result.mutateOperationResponses;
  const budgetId = resourceId(
    responses[0]?.campaignBudgetResult?.resourceName,
    base + "/campaignBudgets/"
  );
  const campaignId = resourceId(
    responses[1]?.campaignResult?.resourceName,
    base + "/campaigns/"
  );
  if (
    !(budgetId && campaignId) ||
    result.partialFailureError !== undefined ||
    responses.length !== plan.operations.length ||
    responses.some((row) => Object.keys(row).length !== 1)
  ) {
    return yield* googleAdsFailure("uncertain");
  }
  const ids = new Set<string>();
  const end = 2 + draft.locationIds.length + draft.languageIds.length;
  for (const row of responses.slice(2, end)) {
    const id = resourceId(
      row.campaignCriterionResult?.resourceName,
      base + "/campaignCriteria/" + campaignId + "~"
    );
    if (!id || ids.has(id)) {
      return yield* googleAdsFailure("uncertain");
    }
    ids.add(id);
  }
  if (draft.adGroup) {
    const groupId = resourceId(
      responses[end]?.adGroupResult?.resourceName,
      base + "/adGroups/"
    );
    if (
      !(
        groupId &&
        resourceId(
          responses.at(-1)?.adGroupAdResult?.resourceName,
          base + "/adGroupAds/" + groupId + "~"
        )
      )
    ) {
      return yield* googleAdsFailure("uncertain");
    }
    const keywords = new Set<string>();
    for (const row of responses.slice(end + 1, -1)) {
      const id = resourceId(
        row.adGroupCriterionResult?.resourceName,
        base + "/adGroupCriteria/" + groupId + "~"
      );
      if (!id || keywords.has(id)) {
        return yield* googleAdsFailure("uncertain");
      }
      keywords.add(id);
    }
  }
  return { campaignId, budgetId };
});

export const updateSearchStatus = Effect.fnUntraced(function* (
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute,
  campaignId: string,
  status: "ENABLED" | "PAUSED"
) {
  if (!Schema.is(googleAdsId)(campaignId)) {
    return yield* googleAdsFailure("invalid");
  }
  const base = "customers/" + route.customerId;
  const resourceName = base + "/campaigns/" + campaignId;
  const response = yield* request(
    credentials,
    base + "/googleAds:mutate",
    mutationReceipt,
    {
      loginCustomerId: route.loginCustomerId,
      body: {
        validateOnly: false,
        partialFailure: false,
        mutateOperations: [
          {
            campaignOperation: {
              updateMask: "status",
              update: { resourceName, status },
            },
          },
        ],
      },
    }
  );
  const [entry] = response.mutateOperationResponses;
  if (
    response.partialFailureError !== undefined ||
    response.mutateOperationResponses.length !== 1 ||
    entry?.campaignResult?.resourceName !== resourceName ||
    Object.keys(entry).length !== 1
  ) {
    return yield* googleAdsFailure("uncertain");
  }
});

// A changed budget or target must never prevent verification of a stop.
export const confirmSearchStopped = Effect.fnUntraced(function* (
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute,
  campaignId: string
) {
  if (!Schema.is(googleAdsId)(campaignId)) {
    return yield* googleAdsFailure("invalid");
  }
  const page = yield* search(
    credentials,
    route,
    googlePage(
      Schema.Struct({
        campaign: Schema.Struct({
          resourceName: Schema.Literal(
            "customers/" + route.customerId + "/campaigns/" + campaignId
          ),
          id: Schema.Literal(campaignId),
          status: Schema.Literal("PAUSED"),
        }),
      })
    ),
    `SELECT campaign.resource_name, campaign.id, campaign.status FROM campaign WHERE campaign.id = ${campaignId} LIMIT 2`
  );
  if (page.results?.length !== 1 || page.nextPageToken) {
    return yield* googleAdsFailure("uncertain");
  }
});
