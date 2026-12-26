import { GoogleConsentApi } from "@delulu/contracts/google-advertising";
import { MetaConsentApi } from "@delulu/contracts/meta-advertising";
import { metaTestDatabase } from "@delulu/db/testing/meta-advertising";
import { IdentityService } from "@delulu/services";
import { installGoogleAdsApp } from "@delulu/services/private-google-advertising";
import { installMetaRevision } from "@delulu/services/private-meta-advertising";
import { Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { Env } from "../src/env";
import { GoogleConsentHandlers } from "../src/google-advertising-handlers";
import { MetaConsentHandlers } from "../src/meta-advertising-handlers";
import {
  advertisingBase,
  advertisingCalls,
  subjects,
} from "./advertising-fixture";

const { pg, create, drop } = metaTestDatabase();
const metaReturn = "https://app.example.com/advertising/meta";
const googleReturn = "https://app.example.com/advertising/google";
const settings = {
  META_ADS_REDIRECT_URI: metaReturn,
  FACEBOOK_CLIENT_ID: "123",
  FACEBOOK_CLIENT_SECRET: "platform-meta-secret",
  GOOGLE_ADS_REDIRECT_URI: googleReturn,
  GOOGLE_CLIENT_ID: "platform-google",
  GOOGLE_CLIENT_SECRET: "platform-google-secret",
} satisfies Partial<Env>;

const disposers: (() => Promise<void>)[] = [];
const identities = { ...subjects };
let workspaceId: string;

/** One deployment, configured only through its environment. */
function deployment(overrides: Partial<typeof settings> = settings) {
  const base = advertisingBase(pg, identities, overrides);
  const handler = (provider: "google" | "meta") => {
    const web = HttpRouter.toWebHandler(
      (provider === "meta"
        ? HttpApiBuilder.layer(MetaConsentApi).pipe(
            Layer.provide(MetaConsentHandlers)
          )
        : HttpApiBuilder.layer(GoogleConsentApi).pipe(
            Layer.provide(GoogleConsentHandlers)
          )
      ).pipe(Layer.provideMerge(base), Layer.provide(HttpServer.layerServices))
    );
    disposers.push(web.dispose);
    return advertisingCalls(web.handler, provider, () => workspaceId).call;
  };
  return { base, meta: handler("meta"), google: handler("google") };
}
const query = async (response: Response) => {
  if (response.status !== 200) {
    throw new Error(`Consent did not start: ${response.status}`);
  }
  return new URL(((await response.json()) as { url: string }).url).searchParams;
};
const revisions = () =>
  Effect.runPromise(
    Effect.flatMap(
      SqlClient.SqlClient,
      (sql) =>
        sql<{
          appId: string;
          active: boolean;
        }>`SELECT app_id,revoked_at IS NULL AS active FROM meta_ad_app_revisions WHERE workspace_id=${workspaceId}`
    ).pipe(Effect.provide(pg))
  );

beforeAll(() => Effect.runPromise(create));
beforeEach(async () => {
  identities.owner = "apps_owner_" + crypto.randomUUID();
  workspaceId = await Effect.runPromise(
    Effect.gen(function* () {
      const user = yield* (yield* IdentityService).resolve({
        sub: identities.owner,
      });
      return user.personalWorkspace!.id;
    }).pipe(Effect.provide(advertisingBase(pg, identities)))
  );
});
afterAll(async () => {
  await Promise.all(disposers.map((dispose) => dispose()));
  await Effect.runPromise(drop.pipe(Effect.provide(pg)));
});

it("starts consent with the platform apps in a workspace that never installed one", async () => {
  const { meta, google } = deployment();
  const metaQuery = await query(await meta("start", { mode: "report" }));
  expect(metaQuery.get("client_id")).toBe("123");
  expect(metaQuery.get("redirect_uri")).toBe(metaReturn);
  expect(metaQuery.get("scope")).toBe("ads_read");
  const googleQuery = await query(await google("start", {}));
  expect(googleQuery.get("client_id")).toBe("platform-google");
  expect(googleQuery.get("redirect_uri")).toBe(googleReturn);
});

it("installs one revision for simultaneous first connections and reuses it", async () => {
  const { meta } = deployment();
  const responses = await Promise.all(
    Array.from({ length: 4 }, () => meta("start", { mode: "report" }))
  );
  expect(responses.map((response) => response.status)).toEqual([
    200, 200, 200, 200,
  ]);
  expect((await meta("start", { mode: "report" })).status).toBe(200);
  expect(await revisions()).toEqual([{ appId: "123", active: true }]);
});

it("follows a rotated platform secret", async () => {
  await query(await deployment().meta("start", { mode: "report" }));
  const rotated = deployment({
    ...settings,
    FACEBOOK_CLIENT_SECRET: "rotated-meta-secret",
  });
  await query(await rotated.meta("start", { mode: "report" }));
  expect((await revisions()).filter((row) => row.active)).toHaveLength(1);
  expect(await revisions()).toHaveLength(2);
});

it("keeps an app the workspace installed for itself", async () => {
  const { base, meta, google } = deployment();
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* installMetaRevision(workspaceId, {
        appId: "999",
        secret: Redacted.make("own-secret"),
        redirectUri: metaReturn,
      });
      yield* installGoogleAdsApp(workspaceId, {
        clientId: "own-google",
        clientSecret: Redacted.make("own-secret"),
        redirectUri: googleReturn,
      });
    }).pipe(Effect.provide(base))
  );
  expect(
    (await query(await meta("start", { mode: "report" }))).get("client_id")
  ).toBe("999");
  expect((await query(await google("start", {}))).get("client_id")).toBe(
    "own-google"
  );
});

it("never installs an app for an outsider or an unconfigured deployment", async () => {
  const { meta } = deployment();
  expect(
    (await meta("start", { mode: "report" }, "stranger")).status
  ).toBeGreaterThanOrEqual(400);
  const unconfigured = deployment({});
  expect((await unconfigured.meta("start", { mode: "report" })).status).toBe(
    403
  );
  expect((await unconfigured.google("start", {})).status).toBe(403);
  expect(await revisions()).toEqual([]);
});
