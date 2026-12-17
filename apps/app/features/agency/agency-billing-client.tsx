"use client";

import type { AgencyFundingView } from "@delulu/core/domain/agency-funding";
import { Button } from "@delulu/design-system/components/ui/button";
import { CURRENCY_SYMBOLS, PLANS } from "@delulu/payments/plans";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { CancellationFlow } from "@/features/billing/cancellation-flow";
import { BrandIdentity, BrandLinks } from "@/shell/brand-identity";
import { PageShell } from "@/shell/navigation/page-shell";
import { useApiClient } from "@/shell/providers/api-client";
import { BrandScope } from "@/shell/providers/brand";
import {
  useMutationAtom,
  useResourceAtom,
  useResourceRegistry,
} from "@/shell/state/resources";

const message = (cause: unknown) =>
  cause instanceof Error
    ? cause.message
    : "Could not complete this billing request. Try again.";

export function AgencyBillingClient() {
  const { resources } = useApiClient();
  const accounts = useResourceAtom({
    ...resources.agencyFunding.list(),
    suspense: false,
    throwOnError: false,
    retry: 0,
  });
  const router = useRouter();
  const query = useSearchParams();
  const requestedAgency = query.get("agency");
  const selected =
    requestedAgency === null
      ? accounts.data?.data[0]
      : accounts.data?.data.find((item) => item.agencyId === requestedAgency);
  return (
    <PageShell
      description="Manage the plan that pays for your agency's customer workspaces."
      page="Agency billing"
      pages={["Agency"]}
    >
      <Link
        className="inline-flex min-h-11 items-center underline"
        href="/agency/customers"
      >
        Manage customers
      </Link>
      {accounts.error ? (
        <section role="alert">
          <p>Could not load your financial accounts.</p>
          <Button className="min-h-11" onClick={() => accounts.refetch()}>
            Retry financial accounts
          </Button>
        </section>
      ) : accounts.data ? (
        accounts.data.data.length > 0 ? (
          <>
            <label className="block space-y-2" htmlFor="billing-agency">
              Agency
              <select
                aria-label="Agency"
                className="block h-11 w-full rounded-md border bg-background px-3"
                id="billing-agency"
                onChange={(event) => {
                  const next = new URLSearchParams(query.toString());
                  next.set("agency", event.target.value);
                  next.delete("status");
                  router.replace(`/agency/billing?${next.toString()}`);
                }}
                value={selected?.agencyId ?? ""}
              >
                {!selected && (
                  <option disabled value="">
                    Choose an agency
                  </option>
                )}
                {accounts.data.data.map((item) => (
                  <option key={item.agencyId} value={item.agencyId}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            {selected ? (
              <FundingStatus
                accountId={selected.accountId}
                agencyId={selected.agencyId}
                key={selected.accountId}
              />
            ) : (
              <p role="alert">
                The requested agency billing account is unavailable. Select an
                account you administer.
              </p>
            )}
          </>
        ) : (
          <p>
            You do not administer an agency billing account. Ask an agency
            financial owner to grant access.
          </p>
        )
      ) : (
        <output>Loading agency billing…</output>
      )}
    </PageShell>
  );
}

function FundingStatus({
  agencyId,
  accountId,
}: {
  readonly agencyId: string;
  readonly accountId: string;
}) {
  const { resources } = useApiClient();
  const funding = useResourceAtom({
    ...resources.agencyFunding.get(agencyId),
    suspense: false,
    throwOnError: false,
    retry: 0,
  });
  if (
    funding.error ||
    (funding.data &&
      (funding.data.accountId !== accountId ||
        funding.data.agencyId !== agencyId))
  ) {
    return (
      <section role="alert">
        <p>Could not load the agency plan.</p>
        <Button className="min-h-11" onClick={() => funding.refetch()}>
          Retry agency plan
        </Button>
      </section>
    );
  }
  if (!funding.data) {
    return <output>Loading agency plan…</output>;
  }
  return (
    <BillingControls
      agencyId={agencyId}
      reload={() => funding.refetch()}
      snapshot={funding.data}
    />
  );
}

function BillingControls({
  agencyId,
  snapshot,
  reload,
}: {
  readonly agencyId: string;
  readonly snapshot: AgencyFundingView;
  readonly reload: () => Promise<unknown>;
}) {
  const { resources } = useApiClient();
  const router = useRouter();
  const query = useSearchParams();
  const registry = useResourceRegistry();
  const checkout = useMutationAtom(resources.agencyFunding.checkout(agencyId));
  const resume = useMutationAtom(
    resources.agencyFunding.resumeCheckout(agencyId)
  );
  const portal = useMutationAtom(resources.agencyFunding.portal(agencyId));
  const [currency, setCurrency] = useState<"USD" | "INR">("USD");
  const [interval, setInterval] = useState<"MONTHLY" | "YEARLY">("MONTHLY");
  const [acknowledged, setAcknowledged] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const creationKey = useRef<string | null>(null);
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);
  const navigate = (url: string) => {
    const destination = new URL(url, location.origin);
    if (destination.origin === location.origin) {
      router.push(
        `${destination.pathname}${destination.search}${destination.hash}`
      );
    } else if (destination.protocol === "https:") {
      location.assign(destination.href);
    } else {
      throw new Error("Billing returned an invalid destination. Try again.");
    }
  };
  const operate = async (
    operation: () => Promise<{ readonly url: string }>
  ) => {
    setPending(true);
    setError(null);
    try {
      const result = await operation();
      await registry.invalidateResources({
        queryKey: ["agencies", agencyId, "funding"],
      });
      if (current.current) {
        navigate(result.url);
      }
    } catch (cause) {
      if (current.current) {
        setError(message(cause));
        await reload();
      }
    } finally {
      if (current.current) {
        setPending(false);
      }
    }
  };
  const start = (event: React.FormEvent) => {
    event.preventDefault();
    creationKey.current ??= crypto.randomUUID();
    return operate(() =>
      checkout.mutateAsync({
        plan: "VIBE",
        interval,
        currency,
        idempotencyKey: creationKey.current!,
        purpose: snapshot.freshStartRequired
          ? "fresh_start"
          : snapshot.status === "suspended"
            ? "recovery"
            : "purchase",
        ...(snapshot.freshStartRequired
          ? { acknowledgeDataDeletion: acknowledged }
          : {}),
      })
    );
  };
  const disabled =
    pending ||
    snapshot.operationPending ||
    snapshot.purgeInProgress ||
    snapshot.reconciliationPending;
  return (
    <section className="space-y-5 rounded-lg border p-6">
      {snapshot.brand && (
        <BrandScope brand={snapshot.brand}>
          <header className="flex flex-wrap items-center justify-between gap-x-4 border-b pb-3">
            <BrandIdentity />
            <BrandLinks />
          </header>
        </BrandScope>
      )}
      <div className="space-y-2">
        <h2 className="font-semibold text-lg">
          {snapshot.status === "active"
            ? "Agency plan active"
            : snapshot.status === "suspended"
              ? "Agency plan inactive"
              : "Activate your agency plan"}
        </h2>
        <p>
          Customers use your agency's plan. Their personal subscriptions stay
          separate.
        </p>
        <p className="text-muted-foreground">
          {snapshot.capacity.customersUsed} of {snapshot.capacity.customers}{" "}
          customer workspaces · {snapshot.capacity.membersUsed} of{" "}
          {snapshot.capacity.members} members
        </p>
      </div>
      {query.get("status") === "processing" && snapshot.status !== "active" && (
        <output className="block">
          Checkout returned. Waiting for verified payment confirmation; refresh
          the plan status to check progress.
        </output>
      )}
      {snapshot.reconciliationPending && (
        <p role="alert">
          A payment needs review before access can change. Contact support;
          starting another payment will not resolve the earlier one.
        </p>
      )}
      {snapshot.operationPending && (
        <p role="alert">
          A previous billing operation is still being resolved. Further billing
          changes are paused.
        </p>
      )}
      {snapshot.purgeInProgress && (
        <p role="alert">
          Account data deletion is in progress. New empty setup is available
          after deletion completes.
        </p>
      )}
      {snapshot.status === "active" ? (
        <>
          <p>
            {snapshot.usage.socialAccounts} connected accounts ·{" "}
            {snapshot.usage.monthlyPosts} content items this period
          </p>
          {snapshot.cancelAtPeriodEnd && (
            <p>Cancellation is scheduled for the end of this billing period.</p>
          )}
          <Button
            className="min-h-11"
            disabled={pending}
            onClick={() => operate(() => portal.mutateAsync(undefined))}
          >
            Manage agency payments
          </Button>
        </>
      ) : snapshot.checkoutPending ? (
        <div className="space-y-3">
          <p>
            An agency checkout is already open. Resume it to finish without
            creating another purchase.
          </p>
          <Button
            className="min-h-11"
            disabled={disabled}
            onClick={() => operate(() => resume.mutateAsync(undefined))}
          >
            Resume agency checkout
          </Button>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={start}>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block space-y-2" htmlFor="agency-currency">
              Currency
              <select
                aria-label="Currency"
                className="block h-11 w-full rounded-md border bg-background px-3"
                disabled={disabled}
                id="agency-currency"
                onChange={(event) => {
                  setCurrency(event.target.value as "USD" | "INR");
                  creationKey.current = null;
                }}
                value={currency}
              >
                <option value="USD">USD</option>
                <option value="INR">INR</option>
              </select>
            </label>
            <label className="block space-y-2" htmlFor="agency-interval">
              Billing interval
              <select
                aria-label="Billing interval"
                className="block h-11 w-full rounded-md border bg-background px-3"
                disabled={disabled}
                id="agency-interval"
                onChange={(event) => {
                  setInterval(event.target.value as "MONTHLY" | "YEARLY");
                  creationKey.current = null;
                }}
                value={interval}
              >
                <option value="MONTHLY">Monthly</option>
                <option value="YEARLY">Yearly</option>
              </select>
            </label>
          </div>
          <p>
            Vibe · {CURRENCY_SYMBOLS[currency]}
            {
              PLANS.VIBE.price[currency][
                interval === "YEARLY" ? "yearly" : "monthly"
              ]
            }{" "}
            per {interval === "YEARLY" ? "year" : "month"}. Up to{" "}
            {PLANS.VIBE.limits.organizations} customer workspaces and{" "}
            {PLANS.VIBE.limits.teamMembers} members.
          </p>
          {snapshot.freshStartRequired && (
            <label className="flex min-h-11 items-center gap-3">
              <input
                checked={acknowledged}
                disabled={disabled}
                onChange={(event) => setAcknowledged(event.target.checked)}
                type="checkbox"
              />
              I understand deleted content cannot be restored. Start fresh with
              empty customer workspaces.
            </label>
          )}
          <Button
            className="min-h-11"
            disabled={
              disabled || (snapshot.freshStartRequired && !acknowledged)
            }
            type="submit"
          >
            {pending
              ? "Opening checkout…"
              : snapshot.freshStartRequired
                ? "Start a new empty agency setup"
                : "Activate agency plan"}
          </Button>
        </form>
      )}
      <Button
        className="min-h-11"
        disabled={pending}
        onClick={() => reload()}
        variant="outline"
      >
        Refresh plan status
      </Button>
      <CancellationFlow agencyId={agencyId} key={agencyId} />
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
