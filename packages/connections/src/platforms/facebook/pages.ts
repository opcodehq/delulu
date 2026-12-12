import { Schema } from "effect";
import {
  makeTargetSelection,
  type SelectionScope,
} from "../../target-selection";
import type { CallbackContext } from "../../types";
import { GRAPH_VERSION } from "./constants";

const Page = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  access_token: Schema.optional(Schema.String),
  tasks: Schema.Array(Schema.String),
});
const decode = Schema.decodeUnknownSync(
  Schema.Struct({
    data: Schema.Array(Page),
    paging: Schema.optional(
      Schema.Struct({
        next: Schema.optional(Schema.String),
        cursors: Schema.optional(
          Schema.Struct({ after: Schema.optional(Schema.String) })
        ),
      })
    ),
  })
);
const selection = makeTargetSelection({
  prefix: "fb-targets",
  schema: Schema.Struct({ state: Schema.String, pages: Schema.Array(Page) }),
  expiredMessage: "Facebook Page selection expired",
});
const numericId = /^\d+$/;
export async function discoverFacebookPages(accessToken: string) {
  const pages = new Map<string, typeof Page.Type>();
  const cursors = new Set<string>();
  const url = new URL(
    `https://graph.facebook.com/${GRAPH_VERSION}/me/accounts`
  );
  url.searchParams.set("fields", "id,name,tasks,access_token");
  url.searchParams.set("limit", "100");
  const signal = AbortSignal.timeout(15_000);
  for (let i = 0; i < 20; i++) {
    const response = await fetch(url.href, {
      redirect: "error",
      headers: { Authorization: "Bearer " + accessToken },
      signal,
    });
    if (!response.ok) {
      throw new Error("Unable to list Facebook Pages");
    }
    const batch = decode(await response.json());
    for (const page of batch.data) {
      if (!(numericId.test(page.id) && page.name.trim())) {
        throw new Error("Invalid Facebook Page identity");
      }
      pages.set(page.id, page);
    }
    if (!batch.paging?.next) {
      return [...pages.values()];
    }
    const after = batch.paging.cursors?.after;
    if (!after || cursors.has(after)) {
      throw new Error("Incomplete Facebook Page list");
    }
    cursors.add(after);
    url.searchParams.set("after", after);
  }
  throw new Error("Facebook Page list exceeded the pagination limit");
}

export const storeFacebookPages = selection.store;
type ReadSelection = SelectionScope & { state: string; selectionId: string };
const load = async (input: ReadSelection) => {
  const stored = await selection.load(input);
  if (!input.state || stored.state !== input.state) {
    throw new Error("Facebook connection attempt changed");
  }
  return stored.pages;
};
const choice = (page: typeof Page.Type) => ({
  id: page.id,
  name: page.name,
  canPublish:
    Boolean(page.access_token) && page.tasks.includes("CREATE_CONTENT"),
  canAnalyze: page.tasks.includes("ANALYZE"),
});
export type FacebookPageChoice = ReturnType<typeof choice>;
export async function listStoredFacebookPages(input: ReadSelection) {
  return (await load(input)).map(choice);
}
export async function connectFacebookTarget(
  input: ReadSelection & { targetId: string; upsert: CallbackContext["upsert"] }
) {
  const page = (await load(input)).find((item) => item.id === input.targetId);
  if (!(page?.access_token && choice(page).canPublish)) {
    throw new Error("Facebook Page publishing unavailable");
  }
  const result = await input.upsert({
    socialType: "FACEBOOK",
    accessToken: page.access_token,
    profileId: page.id,
    username: page.name,
    fullName: page.name,
  });
  await selection.clear(input);
  return { ...result, name: page.name, profileId: page.id };
}
