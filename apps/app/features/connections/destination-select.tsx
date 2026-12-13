"use client";

import { BrandPresentation, BrandUrl } from "@delulu/core/domain/brand";
import { Button } from "@delulu/design-system/components/ui/button";
import {
  RadioGroup,
  RadioGroupItem,
} from "@delulu/design-system/components/ui/radio-group";
import { Icon } from "@delulu/design-system/providers/icon";
import { Loading03Icon } from "@delulu/icons";
import { Schema } from "effect";
import { useSearchParams } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { BrandIdentity } from "@/shell/brand-identity";
import { AuthorizationShell } from "@/shell/navigation/authorization-shell";
import { BrandScope } from "@/shell/providers/brand";

export interface DestinationChoice {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  /** Shown but not selectable, e.g. an unverified business location. */
  readonly disabled?: boolean;
}

interface DestinationBrand {
  brand: BrandPresentation;
  brandReturn: string;
}
const returnPath = /^\/connection\/[0-9a-f]{64}$/;
function validReturn(value: unknown): value is string {
  if (!Schema.is(BrandUrl)(value)) {
    return false;
  }
  const url = new URL(value);
  return returnPath.test(url.pathname) && value === url.origin + url.pathname;
}
interface CompletionResult {
  readonly brandReturn?: string;
  readonly status?: "created" | "updated" | "transfer_required";
  readonly name?: string;
  readonly profileId?: string;
  readonly connectionId?: string;
  readonly sourceWorkspaceId?: string;
  readonly transferToken?: string;
  readonly client?: "cli" | "mcp";
  readonly returnTarget?: "socials" | "onboarding-connect";
  readonly error?: { readonly message?: string };
}

export interface DestinationSelectCopy {
  readonly heading: string;
  readonly description: string;
  readonly loading: string;
  readonly groupLabel: string;
  readonly invalid: string;
  readonly empty: string;
  readonly loadFailed: string;
  readonly connectFailed: string;
}

const apiBaseUrl =
  process.env.NEXT_PUBLIC_API_URL ??
  (process.env.NODE_ENV === "development"
    ? "http://localhost:8788"
    : "https://api.delulu.social");

const callbackDestination = (
  provider: string,
  result: CompletionResult
): string => {
  const path =
    result.returnTarget === "onboarding-connect"
      ? "/onboarding?step=connect"
      : "/socials";
  const url = new URL(path, window.location.origin);
  url.searchParams.set("provider", provider);
  if (result.status === "transfer_required") {
    url.searchParams.set("notification", "transfer_required");
    for (const key of [
      "connectionId",
      "sourceWorkspaceId",
      "transferToken",
    ] as const) {
      const value = result[key];
      if (value) {
        url.searchParams.set(key, value);
      }
    }
  } else {
    url.searchParams.set("success", "true");
    if (result.client) {
      url.searchParams.set("client", result.client);
    }
    if (result.name) {
      url.hash = new URLSearchParams({
        username: result.name,
        ...(result.profileId ? { profileId: result.profileId } : {}),
      }).toString();
    }
  }
  return `${url.pathname}${url.search}${url.hash}`;
};

/**
 * Second OAuth step for grants that can publish to several destinations. The
 * API keeps credentials in an encrypted, principal-bound selection; this page
 * only sees destination identities and posts the chosen id back.
 */
interface DestinationProps<Target> {
  /** Provider value used by the success/transfer notification. */
  readonly provider: string;
  /** `/v1/connections/{apiPath}/targets|complete`. */
  readonly apiPath: string;
  readonly copy: DestinationSelectCopy;
  readonly mark: ReactNode;
  readonly toChoice: (target: Target) => DestinationChoice;
  readonly notice?: (
    targets: readonly Target[],
    searchParams: URLSearchParams
  ) => ReactNode;
}

export function DestinationSelect<Target>(props: DestinationProps<Target>) {
  const searchParams = useSearchParams();
  const selectionId = searchParams.get("selection") ?? "";
  const state = searchParams.get("state") ?? "";
  return (
    <DestinationAttempt
      key={JSON.stringify([props.apiPath, selectionId, state])}
      {...props}
      searchParams={searchParams}
      selectionId={selectionId}
      state={state}
    />
  );
}

function DestinationAttempt<Target>({
  provider,
  apiPath,
  copy,
  mark,
  toChoice,
  notice,
  state,
  selectionId,
  searchParams,
}: DestinationProps<Target> & {
  state: string;
  selectionId: string;
  searchParams: URLSearchParams;
}) {
  const [route, setRoute] = useState<DestinationBrand | null>(null);
  const [saved, setSaved] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [targets, setTargets] = useState<readonly Target[]>([]);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choices = targets.map(toChoice);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setTargets([]);
    setSelected("");
    if (!(selectionId && state)) {
      setError(copy.invalid);
      setLoading(false);
      return;
    }
    const query = new URLSearchParams({ selection: selectionId, state });
    fetch(`${apiBaseUrl}/v1/connections/${apiPath}/targets?${query}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = (await response.json()) as {
          targets?: readonly Target[];
          brand?: unknown;
          brandReturn?: unknown;
          error?: { message?: string };
        };
        if (!(response.ok && body.targets?.length)) {
          throw new Error(body.error?.message ?? copy.empty);
        }
        if (controller.signal.aborted) {
          return;
        }
        if (body.brand !== undefined || body.brandReturn !== undefined) {
          if (
            !(
              Schema.is(BrandPresentation)(body.brand) &&
              validReturn(body.brandReturn)
            )
          ) {
            throw new Error(copy.invalid);
          }
          setRoute({ brand: body.brand, brandReturn: body.brandReturn });
        }
        setTargets(body.targets);
        setSelected(
          body.targets.map(toChoice).find((choice) => !choice.disabled)?.id ??
            ""
        );
      })
      .catch((cause) => {
        if (controller.signal.aborted) {
          return;
        }
        setError(cause instanceof Error ? cause.message : copy.loadFailed);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => {
      controller.abort();
      pending.current?.abort();
    };
  }, [selectionId, state]);

  const connect = async () => {
    if (!selected || submitting || pending.current || saved) {
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(
        `${apiBaseUrl}/v1/connections/${apiPath}/complete`,
        {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ state, selectionId, targetId: selected }),
        }
      );
      const result = (await response.json()) as CompletionResult;
      if (controller.signal.aborted) {
        return;
      }
      if (
        !response.ok ||
        result.error ||
        !["created", "updated", "transfer_required"].includes(
          result.status ?? ""
        )
      ) {
        throw new Error(result.error?.message ?? copy.connectFailed);
      }
      if (
        result.status !== "transfer_required" &&
        (route || result.brandReturn !== undefined)
      ) {
        setSaved(true);
        if (
          !route ||
          result.brandReturn !== route.brandReturn ||
          result.client ||
          result.returnTarget === "onboarding-connect"
        ) {
          setError(
            "The return address changed. Check Connected Accounts before trying again."
          );
          return;
        }
        const link = document.createElement("a");
        link.href = route.brandReturn;
        link.rel = "noreferrer";
        link.referrerPolicy = "no-referrer";
        link.click();
        return;
      }
      window.location.assign(callbackDestination(provider, result));
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : copy.connectFailed);
      }
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) {
        setSubmitting(false);
      }
    }
  };

  return (
    <BrandScope brand={route?.brand ?? null}>
      <AuthorizationShell>
        <section className="space-y-4">
          <BrandIdentity />
          <div className="space-y-2">
            <h1 className="font-semibold text-lg tracking-tight">
              {copy.heading}
            </h1>
            <p className="text-muted-foreground text-sm leading-relaxed">
              {copy.description}
            </p>
          </div>

          {loading ? (
            <output className="flex items-center gap-2 py-3">
              <Icon className="animate-spin" icon={Loading03Icon} size={20} />
              <span className="text-muted-foreground text-sm">
                {copy.loading}
              </span>
            </output>
          ) : error && targets.length === 0 ? (
            <p className="text-muted-foreground text-sm" role="alert">
              {error}
            </p>
          ) : (
            <RadioGroup
              aria-label={copy.groupLabel}
              className="gap-2"
              disabled={submitting}
              onValueChange={setSelected}
              value={selected}
            >
              {choices.map((choice, index) => (
                <label
                  className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 py-2 transition-colors hover:bg-muted/40 has-disabled:cursor-not-allowed has-[[data-state=checked]]:border-primary/50 has-[[data-state=checked]]:bg-primary/5 has-disabled:opacity-60 has-focus-visible:ring-2 has-focus-visible:ring-ring"
                  data-slot="account-choice"
                  htmlFor={`${apiPath}-target-${index}`}
                  key={choice.id}
                >
                  <RadioGroupItem
                    disabled={choice.disabled}
                    id={`${apiPath}-target-${index}`}
                    value={choice.id}
                  />
                  {mark}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-sm">
                      {choice.name}
                    </span>
                    <span className="block truncate text-muted-foreground text-xs">
                      {choice.detail}
                    </span>
                  </span>
                </label>
              ))}
            </RadioGroup>
          )}

          {error && targets.length > 0 ? (
            <p className="text-muted-foreground text-sm" role="alert">
              {error}
            </p>
          ) : null}
          {!loading && targets.length > 0
            ? notice?.(targets, searchParams)
            : null}
          <Button
            className="min-h-11 w-full"
            disabled={loading || submitting || saved || !selected}
            onClick={connect}
          >
            {submitting ? (
              <>
                <Icon
                  className="mr-2 animate-spin"
                  icon={Loading03Icon}
                  size={18}
                />
                Connecting…
              </>
            ) : (
              "Connect destination"
            )}
          </Button>
          {!loading && targets.length === 0 ? (
            <a
              className="flex min-h-11 items-center justify-center text-sm underline"
              href="/socials"
            >
              Back to Connected Accounts
            </a>
          ) : null}
        </section>
      </AuthorizationShell>
    </BrandScope>
  );
}

export function BackToConnectedAccounts() {
  return (
    <a className="flex min-h-11 items-center underline" href="/socials">
      Back to Connected Accounts
    </a>
  );
}
