import { MetaConsentApi } from "@delulu/contracts/meta-advertising";
import { metaTestDatabase } from "@delulu/db/testing/meta-advertising";
import { IdentityService } from "@delulu/services";
import { installMetaRevision } from "@delulu/services/private-meta-advertising";
import { Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { afterAll, afterEach, beforeAll, vi } from "vitest";

import { MetaConsentHandlers } from "../src/meta-advertising-handlers";
import {
  advertisingBase,
  advertisingCalls,
  subjects,
} from "./advertising-fixture";

export const account = {
  id: "act_42",
  account_id: "42",
  account_status: 1,
  name: "Test account",
  currency: "USD",
  timezone_name: "UTC",
};
export function metaFixture() {
  const { pg, create, drop } = metaTestDatabase();
  const base = advertisingBase(pg);
  const { handler, dispose } = HttpRouter.toWebHandler(
    HttpApiBuilder.layer(MetaConsentApi).pipe(
      Layer.provide(MetaConsentHandlers),
      Layer.provideMerge(base),
      Layer.provide(HttpServer.layerServices)
    )
  );
  let workspaceId: string;
  beforeAll(async () => {
    workspaceId = await Effect.runPromise(
      Effect.gen(function* () {
        yield* create;
        const user = yield* (yield* IdentityService).resolve({
          sub: subjects.owner,
        });
        const id = user.personalWorkspace!.id;
        yield* installMetaRevision(id, {
          appId: "123",
          secret: Redacted.make("test-private-secret"),
          redirectUri: "https://app.example.com/ads/meta",
        });
        return id;
      }).pipe(Effect.provide(base))
    );
  });
  afterAll(async () => {
    await dispose();
    await Effect.runPromise(drop.pipe(Effect.provide(pg)));
  });
  afterEach(() => vi.restoreAllMocks());
  const { call, start } = advertisingCalls(handler, "meta", () => workspaceId);
  async function managementAttempt() {
    const send = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected Meta call"));
    const queue = (...items: unknown[]) => {
      for (const item of items) {
        send.mockResolvedValueOnce(Response.json(item));
      }
    };
    const deadline = Math.floor(Date.now() / 1000) + 600;
    const inspect = (scopes: string[]) => ({
      data: {
        app_id: "123",
        user_id: "7",
        is_valid: true,
        type: "USER",
        scopes,
        expires_at: deadline,
        data_access_expires_at: deadline,
      },
    });
    const report = inspect(["ads_read"]);
    const both = inspect(["ads_read", "ads_management"]);
    const writable = { ...account, user_tasks: ["ADVERTISE", "ANALYZE"] };
    const viewer = { ...account, user_tasks: ["ANALYZE"] };
    const issued = { access_token: "private-token" };
    const response = await call("start", { mode: "manage" });

    const { url, attemptId, proof } = (await response.json()) as {
      url: string;
      attemptId: string;
      proof: string;
    };
    const target = new URL(url);

    const attempt = { attemptId, proof };
    return {
      response,
      send,
      queue,
      report,
      both,
      writable,
      viewer,
      issued,
      target,
      attempt,
    };
  }
  async function managedAccount(ids = [account.account_id]) {
    const fixture = await managementAttempt();
    const { queue, issued, both, writable, attempt, target } = fixture;
    const managed = ids.map((id) => ({
      ...writable,
      id: "act_" + id,
      account_id: id,
    }));
    queue(issued, both, ...managed, both);
    const callback = await call("callback", {
      ...attempt,
      state: target.searchParams.get("state"),
      code: "private",
    });
    const complete = await call("complete", {
      ...attempt,
      accountIds: managed.map((item) => item.id),
      completionId: crypto.randomUUID(),
    });
    if (callback.status !== 200 || complete.status !== 200) {
      throw new Error("Failed to prepare the management grant");
    }
    const linked = (await (await call("linked", {})).json()) as {
      accounts: { grantId: string }[];
    };
    const previous = linked.accounts[0]!.grantId;
    const preview = "campaigns/preview";
    const draft = {
      accountId: account.id,
      grantId: previous,
      name: "Summer hiring",
      currency: "USD",
      lifetimeBudgetMinor: "9007199254740993",
      objective: "OUTCOME_TRAFFIC",
      categories: ["EMPLOYMENT"],
      categoryCountries: ["US", "CA"],
    };
    return { ...fixture, draft, previous, preview, managed };
  }

  return {
    call,
    start,
    base,
    pg,
    managedAccount,
    managementAttempt,
    get workspaceId() {
      return workspaceId;
    },
  };
}
