/**
 * Publication decisions shared by the SDK, API and docs. Private groups remain
 * available to authorized application clients.
 *
 * @typedef {{ audience: "public" } | { audience: "private", reason: string }} GroupAudience
 */

/** @type {Readonly<Record<string, GroupAudience>>} */
export const sdkGroupAudiences = Object.freeze({
  admin: {
    audience: "private",
    reason: "Platform administration is outside the customer SDK surface.",
  },
  agencies: { audience: "public" },
  agencyCancellations: {
    audience: "private",
    reason:
      "Agency subscription cancellation and retention workflows are application billing controls.",
  },
  agencyCustomers: { audience: "public" },
  agencyFunding: {
    audience: "private",
    reason:
      "Agency checkout and payment-portal workflows are application billing controls.",
  },
  agent: {
    audience: "private",
    reason:
      "Managed agent runtime configuration and run orchestration are outside the published social API contract.",
  },
  agentChannels: {
    audience: "private",
    reason:
      "Managed agent messaging-channel setup is outside the published social API contract.",
  },
  agentComputer: {
    audience: "private",
    reason:
      "Agent computer execution and environment controls require a separate publication review.",
  },
  analytics: { audience: "public" },
  workspaceWebhooks: { audience: "public" },
  articles: { audience: "public" },
  automations: { audience: "public" },
  billing: {
    audience: "private",
    reason:
      "Workspace subscription, checkout and cancellation workflows are application billing controls.",
  },
  billingAccounts: {
    audience: "private",
    reason:
      "Pooled billing ownership and payment-account management are application billing controls.",
  },
  channelDestinations: { audience: "public" },
  channelMessages: { audience: "public" },
  cmsConnections: { audience: "public" },
  connections: { audience: "public" },
  health: {
    audience: "private",
    reason:
      "Deployment health probes are operational infrastructure rather than customer SDK operations.",
  },
  instance: {
    audience: "private",
    reason:
      "Deployment bootstrap capabilities are not included in the current published SDK surface.",
  },
  me: {
    audience: "private",
    reason:
      "Session identity and first-party workspace discovery are not included in the current published SDK surface.",
  },
  media: { audience: "public" },
  posts: { audience: "public" },
  publicBrands: { audience: "public" },
  publicShares: { audience: "public" },
  reviews: { audience: "public" },
  shareLinks: { audience: "public" },
  socialAdvertising: { audience: "public" },
  transcriptions: {
    audience: "private",
    reason:
      "Transcription subscription and checkout operations have no published SDK contract yet.",
  },
  workspaceBrands: { audience: "public" },
  workspaceFiles: {
    audience: "private",
    reason:
      "Managed agent workspace-file storage requires a separate publication review.",
  },
});

/**
 * Every registered group needs an explicit decision before any public output is
 * generated. A new group is never public or silently omitted by default.
 *
 * @param {Iterable<string>} groupNames
 * @param {Readonly<Record<string, GroupAudience>>} policy
 * @returns {ReadonlySet<string>}
 */
export function selectPublicSdkGroups(groupNames, policy = sdkGroupAudiences) {
  const groups = new Set(groupNames);
  const unclassified = [...groups]
    .filter((name) => !Object.hasOwn(policy, name))
    .sort();
  const unknown = Object.keys(policy)
    .filter((name) => !groups.has(name))
    .sort();
  const problems = [];
  if (unclassified.length) {
    problems.push(`Unclassified API groups: ${unclassified.join(", ")}`);
  }
  if (unknown.length) {
    problems.push(`Unknown API group audience entries: ${unknown.join(", ")}`);
  }
  for (const [name, decision] of Object.entries(policy)) {
    if (
      !(
        decision &&
        (decision.audience === "public" || decision.audience === "private")
      )
    ) {
      problems.push(`Invalid API group audience: ${name}`);
    } else if (
      decision.audience === "private" &&
      !(typeof decision.reason === "string" && decision.reason.trim())
    ) {
      problems.push(`Private API group needs an omission reason: ${name}`);
    }
  }
  if (problems.length) {
    throw new Error(problems.join("; "));
  }
  return new Set(
    [...groups].filter((name) => policy[name].audience === "public")
  );
}
