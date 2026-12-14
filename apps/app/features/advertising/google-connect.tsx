"use client";

import {
  type AdvertisingBrowserContext,
  type createGoogleAdsClient,
  type GoogleAdAccount,
  type GoogleAdStatus,
  googleAdsConsent,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { LinkedAccounts } from "./linked-accounts";
import { takeAdvertisingCallback } from "./take-callback";

type Props = AdvertisingBrowserContext & {
  client: ReturnType<typeof createGoogleAdsClient>;
  redirectUri: string;
};
type Connection = ReturnType<typeof googleAdsConsent>;
type Route = Pick<GoogleAdAccount, "customerId" | "loginCustomerId">;
const messages = {
  pending: "Waiting for authorization. Cancel to start over.",
  issuing: "Google is confirming authorization.",
  selecting: "Choose a direct account or open a manager to see its clients.",
  completed: "Google Ads account saved.",
  cancelled: "Connection cancelled.",
  uncertain: "Google did not confirm the exchange. Start a new connection.",
  expired: "Authorization expired. Start a new connection.",
};
const limit = 25;
export function GoogleConnect(props: Props) {
  return (
    <GoogleConnection
      key={JSON.stringify([props.workspaceId, props.userId, props.sessionId])}
      {...props}
    />
  );
}

function GoogleConnection({
  client,
  workspaceId,
  userId,
  sessionId,
  redirectUri,
}: Props) {
  const [status, setStatus] = useState<GoogleAdStatus | null>(null);
  const [roots, setRoots] = useState<readonly string[]>([]);
  const [root, setRoot] = useState<GoogleAdAccount>();
  const [accounts, setAccounts] = useState<readonly GoogleAdAccount[]>([]);
  const [offset, setOffset] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<Route>();
  const [locked, setLocked] = useState(false);
  const [measurement, setMeasurement] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const started = useRef(false);
  const running = useRef(false);
  const run = useCallback(
    async (action: (flow: Connection) => Promise<void>) => {
      if (running.current) {
        return;
      }
      running.current = true;
      setBusy(true);
      setError(false);
      try {
        await action(
          googleAdsConsent(
            client,
            { workspaceId, userId, sessionId },
            window.sessionStorage
          )
        );
      } catch {
        setError(true);
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [client, workspaceId, userId, sessionId]
  );
  const restore = useCallback(
    (query?: URLSearchParams) =>
      run(async (flow) => {
        const result = await flow.recover(query);
        setStatus(result);
        setMeasurement(false);
        setRoot(undefined);
        setAccounts([]);
        setRoots([]);
        setOffset(0);
        setCursor(null);
        const selection = flow.selection();
        setSelected(selection);
        setLocked(!!selection);
        if (result?.phase === "selecting" && !selection) {
          setRoots(await flow.roots());
        }
      }),
    [run]
  );
  useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    restore(takeAdvertisingCallback());
  }, [restore]);
  function open(id: string) {
    return run(async (flow) => {
      setSelected(undefined);
      setAccounts([]);
      setOffset(0);
      setCursor(null);
      setRoot(undefined);
      const profile = await flow.inspect(id);
      if (profile.manager && profile.status === "ENABLED") {
        const page = await flow.clients(id);
        setAccounts(page.accounts);
        setCursor(page.nextCursor);
      } else if (!profile.manager) {
        setAccounts([profile]);
      }
      setRoot(profile);
    });
  }
  function next() {
    if (!(root?.manager && cursor)) {
      return;
    }
    run(async (flow) => {
      const page = await flow.clients(root.customerId, cursor);
      setAccounts(page.accounts);
      setSelected(undefined);
      setOffset(0);
      setCursor(page.nextCursor);
    });
  }
  const active =
    status && ["selecting", "issuing", "pending"].includes(status.phase);
  return (
    <main className="mx-auto max-w-xl space-y-5 px-5 py-10">
      <header className="space-y-2">
        <p className="font-medium text-muted-foreground text-sm">Advertising</p>
        <h1 className="font-semibold text-2xl tracking-tight">
          Connect Google Ads
        </h1>
        <p className="text-muted-foreground text-sm">
          Google asks for permission to manage ads. Connecting an account does
          not start a campaign or upload conversions.
        </p>
      </header>
      {status && <output className="block">{messages[status.phase]}</output>}
      {error && (
        <p role="alert">
          We couldn’t confirm the connection. Check its status in the original
          tab before trying again.
        </p>
      )}
      {busy && <p aria-live="polite">Checking connection…</p>}
      {status?.phase === "selecting" && !locked && (
        <>
          <fieldset className="space-y-2" disabled={busy}>
            <legend className="font-medium">Direct access</legend>
            {!(roots.length || busy || error) && (
              <p>No accessible Google Ads accounts.</p>
            )}
            <div className="flex flex-wrap gap-2">
              {roots.map((id) => (
                <Button
                  aria-pressed={root?.customerId === id}
                  className="min-h-11"
                  key={id}
                  onClick={() => open(id)}
                  variant={root?.customerId === id ? "default" : "outline"}
                >
                  Inspect {id}
                </Button>
              ))}
            </div>
          </fieldset>
          {root && (
            <fieldset className="divide-y rounded-lg border" disabled={busy}>
              <legend className="max-w-full break-words px-2 font-medium">
                {root.manager ? "Manager" : "Account"} {root.customerId} ·{" "}
                {root.name || "Unnamed"}
              </legend>
              {root.status !== "ENABLED" ? (
                <p className="p-3">Access unavailable · {root.status}</p>
              ) : (
                !accounts.length && (
                  <p className="p-3">No clients on this page.</p>
                )
              )}
              {accounts.slice(offset, offset + limit).map((item) => (
                <label
                  className="flex min-h-11 items-center gap-3 p-3"
                  key={item.customerId}
                >
                  <input
                    checked={selected?.customerId === item.customerId}
                    disabled={item.manager || item.status !== "ENABLED"}
                    name="googleCustomer"
                    onChange={() => setSelected(item)}
                    type="radio"
                  />
                  <span className="min-w-0 break-words">
                    {item.name || "Unnamed account"} · {item.customerId}
                    <span className="block text-muted-foreground text-sm">
                      {item.currency} · {item.timeZone}
                      {item.testAccount && " · Test account"}
                      {item.manager && " · Manager"}
                      {item.status !== "ENABLED" && " · " + item.status}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <div className="flex flex-wrap gap-2">
            {offset > 0 && (
              <Button
                className="min-h-11"
                disabled={busy}
                onClick={() => setOffset(offset - limit)}
                variant="outline"
              >
                Previous clients
              </Button>
            )}
            {(offset + limit < accounts.length || cursor) && (
              <Button
                className="min-h-11"
                disabled={busy}
                onClick={() =>
                  offset + limit < accounts.length
                    ? setOffset(offset + limit)
                    : next()
                }
                variant="outline"
              >
                Next clients
              </Button>
            )}
          </div>
        </>
      )}
      {status?.phase === "selecting" && selected && (
        <p>
          Customer {selected.customerId}
          {selected.loginCustomerId
            ? " through manager " + selected.loginCustomerId
            : " with direct access"}
        </p>
      )}
      {!active && (
        <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3">
          <input
            aria-describedby="google-measurement-description"
            aria-labelledby="google-measurement-label"
            checked={measurement}
            className="mt-1 size-4 shrink-0"
            disabled={busy}
            onChange={(event) => setMeasurement(event.currentTarget.checked)}
            type="checkbox"
          />
          <span>
            <span className="block font-medium" id="google-measurement-label">
              Request conversion measurement access
            </span>
            <span
              className="block text-muted-foreground text-sm"
              id="google-measurement-description"
            >
              Optional. Google Data Manager access lets you send conversion
              events and check their delivery. You still need customer consent
              for each event.
            </span>
          </span>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {status?.phase === "selecting" && (
          <Button
            className="min-h-11"
            disabled={busy || !selected}
            onClick={() =>
              run(async (flow) => {
                if (!selected) {
                  return;
                }
                setLocked(true);
                setStatus(await flow.complete(selected));
              })
            }
          >
            Save account
          </Button>
        )}
        {(error || active) && (
          <Button
            className="min-h-11"
            disabled={busy}
            onClick={() => restore()}
            variant="outline"
          >
            Check status
          </Button>
        )}
        {active ? (
          <Button
            className="min-h-11"
            disabled={busy}
            onClick={() => run(async (flow) => setStatus(await flow.cancel()))}
            variant="outline"
          >
            Cancel
          </Button>
        ) : (
          <Button
            className="min-h-11"
            disabled={busy}
            onClick={() =>
              run(async (flow) =>
                window.location.assign(
                  await flow.start(
                    redirectUri,
                    measurement ? { measurement: true } : undefined
                  )
                )
              )
            }
          >
            Continue with Google
          </Button>
        )}
      </div>
      {!(active || busy) && (
        <LinkedAccounts
          connection={{ provider: "Google Ads", client }}
          workspaceId={workspaceId}
        />
      )}
    </main>
  );
}
