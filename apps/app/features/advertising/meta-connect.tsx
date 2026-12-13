"use client";
import {
  type createMetaConsentClient,
  type MetaAccountsPage,
  type MetaAuthorization,
  type MetaBrowserContext,
  metaConsent,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { MetaLinkedAccounts } from "./meta-linked-accounts";

type Props = MetaBrowserContext & {
  client: ReturnType<typeof createMetaConsentClient>;
  redirectUri: string;
};
type Connection = ReturnType<typeof metaConsent>;
const messages = {
  pending: "Authorization has not returned. Cancel to start over.",
  issuing: "Waiting for Meta to confirm authorization.",
  received: "Checking access to your ad accounts.",
  selecting: "Choose up to 25 accounts. You can select accounts across pages.",
  cancelled: "Connection cancelled.",
  uncertain: "Meta did not confirm the exchange. Start a new connection.",
  expired: "Authorization expired. Start a new connection.",
  completed: "Account selection saved.",
};
export function MetaConnect(props: Props) {
  return (
    <ConnectionForm
      key={JSON.stringify([props.workspaceId, props.userId, props.sessionId])}
      {...props}
    />
  );
}

function ConnectionForm({
  client,
  workspaceId,
  userId,
  sessionId,
  redirectUri,
}: Props) {
  const [status, setStatus] = useState<MetaAuthorization | null>(null);
  const [accounts, setAccounts] = useState<MetaAccountsPage["accounts"]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [ids, setIds] = useState<readonly string[]>([]);
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(true);
  const started = useRef(false);
  const running = useRef(false);
  const run = useCallback(
    async (action: (connection: Connection) => Promise<void>) => {
      if (running.current) {
        return;
      }
      running.current = true;
      setBusy(true);
      setError(false);
      try {
        await action(
          metaConsent(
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
      run(async (connection) => {
        const result = await connection.recover(query);
        setStatus(result);
        setAccounts([]);
        setCursor(null);
        const selection = connection.selection();
        setLocked(Boolean(selection));
        setIds(selection?.accountIds ?? []);
        if (result?.phase === "selecting" && !selection) {
          const page = await connection.accounts();
          setAccounts(page.accounts);
          setCursor(page.nextCursor);
        }
      }),
    [run]
  );
  useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    const query = new URLSearchParams(window.location.search);
    const callback = ["code", "error", "state"].some((name) => query.has(name));
    if (callback) {
      window.history.replaceState(
        window.history.state,
        "",
        window.location.pathname
      );
    }
    restore(callback ? query : undefined);
  }, [restore]);

  const active =
    status &&
    ["pending", "issuing", "received", "selecting"].includes(status.phase);
  const toggle = (id: string) =>
    setIds((current) =>
      current.includes(id)
        ? current.filter((value) => value !== id)
        : [...current, id]
    );
  return (
    <main className="mx-auto max-w-xl space-y-5 px-5 py-10">
      <header className="space-y-2">
        <p className="font-medium text-muted-foreground text-sm">Advertising</p>
        <h1 className="font-semibold text-2xl tracking-tight">
          Connect Meta ad accounts
        </h1>
        <p className="text-muted-foreground text-sm">
          Read-only access lets you view reporting data. This connection cannot
          change campaigns or spend money.
        </p>
      </header>
      {status && <output className="block">{messages[status.phase]}</output>}
      {error && (
        <p role="alert">
          We couldn’t confirm this connection. Check its status in the original
          tab. If you lost the browser session, start again.
        </p>
      )}
      {status?.phase === "selecting" && (
        <>
          {locked ? (
            <p>Confirm the same selection again to recover the saved result.</p>
          ) : (
            <fieldset className="divide-y rounded-lg border" disabled={busy}>
              <legend className="sr-only">Ad accounts</legend>
              {accounts.map((account) => (
                <label
                  className="flex min-h-11 items-center gap-3 p-3"
                  key={account.id}
                >
                  <input
                    checked={ids.includes(account.id)}
                    disabled={ids.length >= 25 && !ids.includes(account.id)}
                    onChange={() => toggle(account.id)}
                    type="checkbox"
                  />
                  <span className="min-w-0 break-words">
                    {account.name}
                    <span className="block text-muted-foreground text-sm">
                      {account.id} · {account.currency} · {account.timeZone}
                    </span>
                  </span>
                </label>
              ))}
              {!(accounts.length || busy) && (
                <p className="p-3">
                  {cursor
                    ? "No accounts on this page."
                    : "No ad accounts found."}
                </p>
              )}
            </fieldset>
          )}
          {cursor && !locked && (
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={() =>
                run(async (connection) => {
                  const next = await connection.accounts(cursor);
                  setAccounts((current) => [
                    ...new Map(
                      [...current, ...next.accounts].map((account) => [
                        account.id,
                        account,
                      ])
                    ).values(),
                  ]);
                  setCursor(next.nextCursor);
                })
              }
              variant="outline"
            >
              Load more accounts
            </Button>
          )}
        </>
      )}
      {status?.phase === "completed" ||
      (locked && status?.phase === "selecting") ? (
        <ul className="space-y-2">
          {(status.phase === "completed" ? status.receipt.accountIds : ids).map(
            (id) => (
              <li key={id}>{id}</li>
            )
          )}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-3">
        {status?.phase === "selecting" && (
          <Button
            className="min-h-11"
            disabled={busy || !ids.length}
            onClick={() =>
              run(async (connection) => {
                setLocked(true);
                setStatus(await connection.complete(ids));
              })
            }
          >
            Connect selected ({ids.length})
          </Button>
        )}
        {(error || (active && status.phase !== "selecting")) && (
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
            onClick={() =>
              run(async (connection) => setStatus(await connection.cancel()))
            }
            variant="outline"
          >
            Cancel
          </Button>
        ) : (
          <Button
            className="min-h-11"
            disabled={busy}
            onClick={() =>
              run(async (connection) =>
                window.location.assign(await connection.start(redirectUri))
              )
            }
          >
            Continue with Meta
          </Button>
        )}
      </div>
      {busy && (
        <p aria-live="polite" className="text-muted-foreground text-sm">
          Checking connection…
        </p>
      )}
      {!(active || busy) && (
        <MetaLinkedAccounts client={client} workspaceId={workspaceId} />
      )}
    </main>
  );
}
