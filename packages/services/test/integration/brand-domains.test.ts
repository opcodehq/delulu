import type { AuthContext } from "@delulu/core";
import { proposalDatabase } from "@delulu/db/testing/proposal";
import { Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { AgencyService } from "../../src/agency";
import { inspectDomain } from "../../src/brand-domain-check";
import {
  claimDomain,
  domainStatus,
  recheckDomains,
  refreshDomain,
  resolveDomain,
  revokeDomain,
} from "../../src/brand-domains";
import { IdentityService } from "../../src/identity";

vi.mock(import("../../src/brand-domain-check"), async (original) => ({
  ...(await original()),
  inspectDomain: vi.fn(),
}));

const { pg, create, drop } = proposalDatabase("brand-domains");
const app = Layer.mergeAll(AgencyService.layer, IdentityService.layer).pipe(
  Layer.provideMerge(pg)
);
const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    SqlClient.SqlClient | AgencyService | IdentityService
  >
) => Effect.runPromise(effect.pipe(Effect.provide(app)));
beforeAll(async () => {
  await run(create);
});
afterAll(async () => {
  await run(drop);
});
afterEach(() => vi.resetAllMocks());
const config = {
  target: "edge.platform.test",
  reservedRoots: ["platform.test"],
  zoneId: "a".repeat(32),
  hostnameIds: new Map(
    ["one", "two", "three"].map((name) => [
      "social." + name + ".test",
      crypto.randomUUID(),
    ])
  ),
  token: Redacted.make("secret"),
};
const ready = {
  ownership: true,
  routing: true,
  hostnameActive: true,
  certificateActive: true,
};
const setup = Effect.gen(function* () {
  const user = yield* (yield* IdentityService).resolve({
    sub: crypto.randomUUID(),
  });
  const auth: AuthContext = {
    credential: "session",
    userId: user.user.id,
    scopes: "full",
  };
  const agency = yield* AgencyService;
  const created = yield* agency.create(auth, { name: "Studio" });
  const brand = yield* agency.patchBrand(auth, created.id, {
    expectedRevision: 1,
    displayName: "Studio",
    accentColor: "#112233",
    published: true,
  });
  return { auth, agencyId: created.id, brand };
});

it("requires ownership and an unrestricted session and never routes partial or expired checks", async () => {
  const owner = await run(setup);
  const stranger = await run(setup);
  const host = "social.one.test";
  for (const auth of [
    stranger.auth,
    { ...owner.auth, credential: "oauth" as const },
  ]) {
    expect(
      (
        await run(
          claimDomain({ ...owner, auth }, host, config).pipe(Effect.flip)
        )
      )._tag
    ).toBe("ForbiddenError");
  }
  const [first, retry] = await Promise.all([
    run(claimDomain(owner, host, config)),
    run(claimDomain(owner, host.toUpperCase(), config)),
  ]);
  expect(first.id).toBe(retry.id);
  expect(first.proof).toBe(retry.proof);
  const resolve = () => run(resolveDomain(host, config));
  expect(await resolve()).toBeNull();
  const probe = vi.mocked(inspectDomain).mockResolvedValue(ready);
  probe.mockResolvedValueOnce({ ...ready, certificateActive: false });
  expect(await run(refreshDomain(owner, first.id, config))).toMatchObject({
    certificateActive: false,
    ownership: true,
  });
  expect(await resolve()).toBeNull();
  await run(refreshDomain(owner, first.id, config));
  const route = await resolve();
  expect(route).toEqual({
    brandId: owner.brand.id,
    publicSlug: owner.brand.publicSlug,
    claimId: first.id,
    revision: owner.brand.revision,
  });
  expect(
    await run(resolveDomain(host, { ...config, target: "other.platform.test" }))
  ).toBeNull();
  expect(
    await run(
      resolveDomain(host, {
        ...config,
        hostnameIds: new Map([[host, crypto.randomUUID()]]),
      })
    )
  ).toBeNull();
  expect(await run(resolveDomain(host + ":443", config))).toBeNull();
  expect(await run(resolveDomain("unknown.studio.test", config))).toBeNull();
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE brands SET published=false WHERE id=${owner.brand.id}`;
      expect(yield* resolveDomain(host, config)).toBeNull();
      yield* sql`UPDATE brands SET published=true WHERE id=${owner.brand.id}`;
      yield* sql`UPDATE brand_domain_claims SET verified_until=clock_timestamp() WHERE id=${first.id}`;
    })
  );
  expect(await resolve()).toBeNull();
  await run(refreshDomain(owner, first.id, config));
  probe.mockRejectedValueOnce(new Error("secret"));
  expect(await run(refreshDomain(owner, first.id, config))).toMatchObject({
    verifiedUntil: null,
  });
  expect(await resolve()).toBeNull();
  expect(
    (await run(domainStatus(stranger, first.id).pipe(Effect.flip)))._tag
  ).toBe("NotFoundError");
});

it("serializes competing proofs and prevents stale completion after removal or reassignment", async () => {
  const a = await run(setup);
  const b = await run(setup);
  const host = "social.two.test";
  const x = await run(claimDomain(a, host, config));
  const y = await run(claimDomain(b, host, config));
  expect(x.proof).not.toBe(y.proof);
  const probe = vi.mocked(inspectDomain).mockResolvedValue(ready);
  const results = await Promise.all([
    run(refreshDomain(a, x.id, config).pipe(Effect.result)),
    run(refreshDomain(b, y.id, config).pipe(Effect.result)),
  ]);
  expect(results.map((r) => r._tag).sort()).toEqual(["Failure", "Success"]);
  const [winner, loser] =
    results[0]?._tag === "Success"
      ? ([
          [a, x],
          [b, y],
        ] as const)
      : ([
          [b, y],
          [a, x],
        ] as const);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<typeof ready>();
  probe.mockImplementationOnce(() => {
    started.resolve();
    return finish.promise;
  });
  const inFlight = run(
    refreshDomain(winner[0], winner[1].id, config).pipe(Effect.result)
  );
  await started.promise;
  await run(revokeDomain(winner[0], winner[1].id));
  expect(await run(resolveDomain(host, config))).toBeNull();
  await run(refreshDomain(loser[0], loser[1].id, config));
  finish.resolve(ready);
  expect((await inFlight)._tag).toBe("Failure");
  expect(await run(resolveDomain(host, config))).toMatchObject({
    claimId: loser[1].id,
    brandId: loser[0].brand.id,
  });
  const replacement = await run(claimDomain(winner[0], host, config));
  expect(replacement.proof).not.toBe(winner[1].proof);
});

it("discards superseded checks and rechecks owner authority after DNS reads", async () => {
  const owner = await run(setup);
  const host = "social.three.test";
  const claim = await run(claimDomain(owner, host, config));
  const probe = vi.mocked(inspectDomain);
  const blocked = async () => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<typeof ready>();
    probe.mockImplementationOnce(() => {
      started.resolve();
      return finish.promise;
    });
    const result = run(
      refreshDomain(owner, claim.id, config).pipe(Effect.result)
    );
    await started.promise;
    return async () => {
      finish.resolve(ready);
      return result;
    };
  };
  const resume = await blocked();
  probe.mockResolvedValueOnce({ ...ready, ownership: false });
  await run(refreshDomain(owner, claim.id, config));
  expect(await resume()).toMatchObject({
    _tag: "Failure",
    failure: { _tag: "ConflictError" },
  });
  expect(await run(resolveDomain(host, config))).toBeNull();
  const finish = await blocked();
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE agency_members SET role='member' WHERE agency_id=${owner.agencyId}`;
    })
  );
  expect(await finish()).toMatchObject({
    _tag: "Failure",
    failure: { _tag: "ForbiddenError" },
  });
  expect(await run(resolveDomain(host, config))).toBeNull();
});

it("renews only due verified bindings, recovers outages and stops on proof loss", async () => {
  const owner = await run(setup);
  const host = "social.four.test";
  const policy = {
    ...config,
    hostnameIds: new Map([[host, crypto.randomUUID()]]),
  };
  const item = await run(claimDomain(owner, host, policy));
  const probe = vi.mocked(inspectDomain).mockResolvedValue(ready);
  const tick = () => run(recheckDomains(policy));
  const due = () =>
    run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE brand_domain_claims SET recheck_at=now() WHERE id=${item.id} AND recheck_at IS NOT NULL`;
      })
    );
  await tick();
  expect(probe).not.toHaveBeenCalled();
  await run(refreshDomain(owner, item.id, policy));
  await tick();
  await due();
  await run(recheckDomains({ ...policy, zoneId: "b".repeat(32) }));
  expect(probe).toHaveBeenCalledTimes(1);
  probe.mockRejectedValueOnce(new Error("unavailable"));
  await Promise.all([tick(), tick()]);
  expect(probe).toHaveBeenCalledTimes(2);
  expect(await run(resolveDomain(host, policy))).toBeNull();
  await due();
  await tick();
  expect(await run(resolveDomain(host, policy))).toMatchObject({
    claimId: item.id,
  });
  await due();
  probe.mockResolvedValueOnce({ ...ready, ownership: false });
  await tick();
  await due();
  await tick();
  expect(probe).toHaveBeenCalledTimes(4);
  expect(await run(resolveDomain(host, policy))).toBeNull();

  await run(refreshDomain(owner, item.id, policy));
  await due();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<typeof ready>();
  probe.mockImplementationOnce(() => {
    started.resolve();
    return finish.promise;
  });
  const task = tick();
  await started.promise;
  await run(revokeDomain(owner, item.id));
  finish.resolve(ready);
  await task;
  expect(await run(resolveDomain(host, policy))).toBeNull();
});

it("requires a successful manual check to enroll a replacement provider binding", async () => {
  const owner = await run(setup);
  const host = "social.five.test";
  const initial = {
    ...config,
    hostnameIds: new Map([[host, crypto.randomUUID()]]),
  };
  const replacement = {
    ...config,
    hostnameIds: new Map([[host, crypto.randomUUID()]]),
  };
  const item = await run(claimDomain(owner, host, initial));
  const probe = vi.mocked(inspectDomain).mockResolvedValue(ready);
  await run(refreshDomain(owner, item.id, initial));
  probe.mockRejectedValueOnce(new Error("unavailable"));
  await run(refreshDomain(owner, item.id, replacement));
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE brand_domain_claims SET recheck_at=now() WHERE id=${item.id} AND recheck_at IS NOT NULL`;
      yield* recheckDomains(replacement);
    })
  );
  expect(probe).toHaveBeenCalledTimes(2);
  expect(await run(resolveDomain(host, replacement))).toBeNull();
});
