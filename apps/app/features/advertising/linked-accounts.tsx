"use client";

import {
  type createGoogleAdsClient,
  type createMetaConsentClient,
  runEffect,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useState } from "react";

import { AdvertisingReport } from "./advertising-report";
import { GoogleSearchForm } from "./google-search-form";
import { MetaCampaignForm } from "./meta-campaign-form";
import { MetaPixel } from "./meta-pixel";

export type AdConnection =
  | { provider: "Meta"; client: ReturnType<typeof createMetaConsentClient> }
  | {
      provider: "Google Ads";
      client: ReturnType<typeof createGoogleAdsClient>;
    };
export interface SavedAccount {
  id: string;
  grantId: string;
  name: string;
  currency: string;
  timeZone: string;
  access: "connected" | "retired" | "expired";
  expiresAt: string | null;
  mode?: "report" | "manage";
  route?: string;
  loginCustomerId?: string | null;
  testAccount?: boolean;
}
interface SavedPage {
  accounts: readonly SavedAccount[];
  nextCursor: string | null;
}

export function LinkedAccounts({
  connection,
  workspaceId,
}: {
  connection: AdConnection;
  workspaceId: string;
}) {
  const [report, setReport] = useState<string>();
  const [page, setPage] = useState<SavedPage>();
  const [confirm, setConfirm] = useState<SavedAccount>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const params = { workspaceId };
  async function review(after?: string, remove?: SavedAccount) {
    if (busy) {
      return;
    }
    setReport(undefined);
    setBusy(true);
    setConfirm(undefined);
    setMessage("");
    try {
      if (remove) {
        const { disconnected } =
          connection.provider === "Meta"
            ? await runEffect(
                connection.client.disconnect({
                  params,
                  payload: { accountId: remove.id, grantId: remove.grantId },
                })
              )
            : await runEffect(
                connection.client.disconnect({
                  params,
                  payload: { customerId: remove.id, grantId: remove.grantId },
                })
              );
        setMessage(
          disconnected
            ? "Account disconnected."
            : "The connection changed. Review the current accounts."
        );
      }
      const payload = after ? { after } : {};
      if (connection.provider === "Meta") {
        setPage(await runEffect(connection.client.linked({ params, payload })));
      } else {
        const page = await runEffect(
          connection.client.linked({ params, payload })
        );
        setPage({
          nextCursor: page.nextCursor,
          accounts: page.accounts.map((item) => ({
            ...item,
            id: item.customerId,
            name: item.name || "Google Ads account",
            expiresAt: item.refreshExpiresAt,
            route:
              (item.testAccount ? "Test account · " : "") +
              (item.loginCustomerId
                ? "Manager " + item.loginCustomerId
                : "Direct access"),
          })),
        });
      }
    } catch {
      setPage(undefined);
      setMessage(
        "Couldn’t verify these connections. Refresh before trying again."
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Saved ad accounts" className="space-y-3 border-t pt-4">
      <Button
        className="min-h-11"
        disabled={busy}
        onClick={() => review()}
        variant="outline"
      >
        {page ? "Refresh accounts" : "Review saved accounts"}
      </Button>
      {message && <output className="block">{message}</output>}
      {page?.accounts.length === 0 && <p>No saved ad accounts.</p>}
      {page && (
        <ul className="space-y-4">
          {page.accounts.map((item) => (
            <li className="space-y-2" key={item.id}>
              <p className="break-words font-medium">
                {item.name} · {item.id}
              </p>
              <p className="text-muted-foreground text-sm">
                {connection.provider === "Meta"
                  ? item.mode === "manage"
                    ? "Campaign management · "
                    : "Reporting only · "
                  : item.route && item.route + " · "}
                {item.currency} · {item.timeZone} ·{" "}
                {item.access === "connected"
                  ? item.expiresAt
                    ? "Authorization expires " +
                      new Date(item.expiresAt).toLocaleString()
                    : "Connected"
                  : item.access === "expired"
                    ? "Authorization expired"
                    : "App retired"}
              </p>
              {item.access === "connected" && !confirm && (
                <div className="space-y-2">
                  <Button
                    aria-expanded={report === item.id}
                    className="min-h-11"
                    disabled={busy}
                    onClick={() =>
                      setReport(report === item.id ? undefined : item.id)
                    }
                    variant="outline"
                  >
                    {report === item.id ? "Close report" : "View report"}
                  </Button>
                  {connection.provider === "Google Ads" && (
                    <GoogleSearchForm
                      account={item}
                      client={connection.client}
                      key={item.grantId}
                      workspaceId={workspaceId}
                    />
                  )}
                  {connection.provider === "Meta" && item.mode === "manage" && (
                    <>
                      {!busy && (
                        <MetaPixel
                          account={item}
                          client={connection.client}
                          key={JSON.stringify([workspaceId, item.grantId])}
                          workspaceId={workspaceId}
                        />
                      )}
                      <MetaCampaignForm
                        account={item}
                        client={connection.client}
                        key={item.grantId}
                        workspaceId={workspaceId}
                      />
                    </>
                  )}
                  {report === item.id && (
                    <AdvertisingReport
                      account={item}
                      connection={connection}
                      key={JSON.stringify([
                        workspaceId,
                        connection.provider,
                        item.grantId,
                        item.loginCustomerId,
                        item.testAccount,
                        item.currency,
                        item.timeZone,
                      ])}
                      workspaceId={workspaceId}
                    />
                  )}
                </div>
              )}
              {confirm?.id === item.id ? (
                <>
                  <p>
                    Disconnect {item.name} from this workspace? This leaves your
                    campaigns running and keeps your permissions at{" "}
                    {connection.provider}.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      className="min-h-11"
                      disabled={busy}
                      onClick={() => review(undefined, item)}
                      variant="destructive"
                    >
                      Confirm disconnect
                    </Button>
                    <Button
                      className="min-h-11"
                      disabled={busy}
                      onClick={() => setConfirm(undefined)}
                      variant="outline"
                    >
                      Keep account
                    </Button>
                  </div>
                </>
              ) : (
                <Button
                  aria-label={"Disconnect " + item.name}
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => {
                    setReport(undefined);
                    setConfirm(item);
                  }}
                  variant="outline"
                >
                  Disconnect
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {page?.nextCursor && (
        <Button
          className="min-h-11"
          disabled={busy}
          onClick={() => review(page.nextCursor ?? undefined)}
          variant="outline"
        >
          Next accounts
        </Button>
      )}
    </section>
  );
}
