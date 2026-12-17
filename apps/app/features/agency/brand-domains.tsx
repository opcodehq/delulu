"use client";
import {
  type BrandDomainClient,
  type DomainClaim,
  runEffect,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@delulu/design-system/components/ui/card";
import { Input } from "@delulu/design-system/components/ui/input";
import { useEffect, useRef, useState } from "react";

function Verification({ item }: { item: DomainClaim }) {
  const expires = Date.parse(item.verifiedUntil ?? "");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(expires)) {
      return;
    }
    const remaining = expires - Date.now();
    if (remaining <= 0) {
      setNow(Date.now());
      return;
    }
    const timer = setTimeout(() => setNow(Date.now()), remaining + 1);
    return () => clearTimeout(timer);
  }, [expires]);
  const checks = [
    ["TXT ownership", item.ownership],
    ["CNAME routing", item.routing],
    ["Hostname", item.hostnameActive],
    ["TLS certificate", item.certificateActive],
  ] as const;
  const passed = checks.every(([, ok]) => ok);
  const verified =
    passed && !!item.checkedAt && !item.checkFailed && expires > now;
  const label = item.checkFailed
    ? "Check unavailable"
    : item.checkedAt
      ? passed
        ? verified
          ? "Verified"
          : "Verification expired"
        : "Waiting for verification"
      : "Not checked";
  return (
    <>
      <output className="block font-medium text-sm">{label}</output>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        {checks.map(([name, ok]) => (
          <div
            className="flex justify-between gap-2 rounded-md bg-muted px-3 py-2"
            key={name}
          >
            <dt>{name}</dt>
            <dd className="font-medium">
              {item.checkFailed || !item.checkedAt
                ? "—"
                : ok
                  ? "Passed"
                  : "Pending"}
            </dd>
          </div>
        ))}
      </dl>
      {item.checkedAt && (
        <p className="text-muted-foreground text-sm">
          Checked {new Date(item.checkedAt).toLocaleString()}
          {verified && <> · Expires {new Date(expires).toLocaleTimeString()}</>}
        </p>
      )}
    </>
  );
}

function DomainDetails({
  item,
  busy,
  change,
}: {
  item: DomainClaim;
  busy: boolean;
  change: (kind: "refresh" | "revoke", claim: DomainClaim) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <article className="min-w-0 space-y-4 border-t pt-5">
      <h3 className="break-all font-semibold">{item.hostname}</h3>
      <Verification item={item} />
      <dl className="space-y-3 text-sm">
        {[
          ["TXT name", item.txtName],
          ["TXT value", item.proof],
          ["CNAME name", item.hostname],
          ["CNAME target", item.cnameTarget],
        ].map(([key, value]) => (
          <div className="grid gap-1 sm:grid-cols-[8rem_1fr]" key={key}>
            <dt className="text-muted-foreground">{key}</dt>
            <dd className="select-all break-all font-mono">{value}</dd>
          </div>
        ))}
      </dl>
      {confirm ? (
        <div className="space-y-3">
          <p className="break-words text-sm">
            Revoke {item.hostname}? This immediately removes its routing
            eligibility. External DNS and certificates stay in place.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={() => setConfirm(false)}
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={() => change("revoke", item)}
              variant="destructive"
            >
              Confirm revocation
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            className="min-h-11"
            disabled={busy}
            onClick={() => change("refresh", item)}
          >
            Check domain
          </Button>
          <Button
            className="min-h-11"
            disabled={busy}
            onClick={() => setConfirm(true)}
            variant="outline"
          >
            Revoke domain
          </Button>
        </div>
      )}
    </article>
  );
}

type Command =
  | { kind: "list"; after?: string }
  | { kind: "claim"; hostname: string }
  | { kind: "refresh" | "revoke"; item: DomainClaim };

export function BrandDomains({
  agencyId,
  client,
}: {
  agencyId: string;
  client: BrandDomainClient;
}) {
  const [items, setItems] = useState<readonly DomainClaim[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hostname, setHostname] = useState("");
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);

  function matchesAgency(item: DomainClaim) {
    return (
      item.agencyId === agencyId && item.txtName === "_delulu." + item.hostname
    );
  }

  async function execute(command: Command) {
    if (pending.current) {
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    const params = { agencyId };
    setBusy(true);
    setFailed(false);
    try {
      async function readPage(after?: string) {
        const page = await runEffect(
          client.list({ params, payload: after ? { after } : {} }),
          signal
        );
        if (signal.aborted) {
          return;
        }
        if (
          page.agencyId !== agencyId ||
          page.items.some(
            (item) => !matchesAgency(item) || item.revokedAt !== null
          ) ||
          (page.nextCursor &&
            (page.nextCursor === after ||
              page.nextCursor !== page.items.at(-1)?.id))
        ) {
          throw new Error("Unexpected domain page");
        }
        setItems((current) => {
          if (!after) {
            return page.items;
          }
          const ids = new Set(current.map((item) => item.id));
          return [
            ...current,
            ...page.items.filter((item) => !ids.has(item.id)),
          ];
        });
        setCursor(page.nextCursor);
      }
      if (command.kind === "list") {
        await readPage(command.after);
      } else if (command.kind === "claim") {
        const item = await runEffect(
          client.claim({ params, payload: { hostname: command.hostname } }),
          signal
        );
        if (signal.aborted) {
          return;
        }
        if (
          !matchesAgency(item) ||
          item.hostname !== command.hostname.toLowerCase() ||
          item.revokedAt
        ) {
          throw new Error("Unexpected claim");
        }
        setItems((current) => [
          item,
          ...current.filter((row) => row.id !== item.id),
        ]);
        setHostname("");
      } else {
        const { id } = command.item;
        const result = await runEffect(
          command.kind === "refresh"
            ? client.refresh({ params, payload: { id } })
            : client.revoke({
                params,
                payload: { id, action: "REVOKE_DOMAIN" },
              }),
          signal
        );
        if (signal.aborted) {
          return;
        }
        if (
          !matchesAgency(result) ||
          result.id !== id ||
          result.proof !== command.item.proof ||
          result.hostname !== command.item.hostname ||
          Boolean(result.revokedAt) !== (command.kind === "revoke")
        ) {
          throw new Error("Unexpected domain result");
        }
        setItems((current) =>
          result.revokedAt
            ? current.filter((row) => row.id !== id)
            : current.map((row) => (row.id === id ? result : row))
        );
        if (result.revokedAt && cursor === id) {
          await readPage();
        }
      }
    } catch {
      if (!signal.aborted) {
        setItems([]);
        setCursor(null);
        setFailed(true);
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    execute({ kind: "list" });
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [agencyId, client]);

  return (
    <section aria-label="Custom domains" className="min-w-0">
      <Card>
        <CardHeader>
          <CardTitle>Custom domains</CardTitle>
          <CardDescription>
            Add a subdomain, then publish the TXT and CNAME records with your
            DNS provider. Verification lasts five minutes. Your brand must also
            be published for routing.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {failed ? (
            <p role="alert">
              Couldn’t confirm the domain changes. Reload the list before trying
              again.
            </p>
          ) : (
            <form
              className="flex flex-col gap-3 sm:flex-row sm:items-end"
              onSubmit={(event) => {
                event.preventDefault();
                if (hostname.trim()) {
                  execute({ kind: "claim", hostname: hostname.trim() });
                }
              }}
            >
              <div className="min-w-0 flex-1 space-y-2">
                <label className="font-medium text-sm" htmlFor="domain-host">
                  Hostname
                </label>
                <Input
                  autoCapitalize="none"
                  autoComplete="off"
                  disabled={busy}
                  id="domain-host"
                  maxLength={245}
                  onChange={(event) => setHostname(event.target.value)}
                  placeholder="clients.example.com"
                  required
                  spellCheck={false}
                  value={hostname}
                />
              </div>
              <Button
                className="min-h-11"
                disabled={busy || !hostname.trim()}
                type="submit"
              >
                Add domain
              </Button>
            </form>
          )}
          {busy && <output>Updating domains…</output>}
          {!(failed || busy || items.length) && (
            <p className="text-muted-foreground text-sm">
              No domains added yet.
            </p>
          )}
          {!failed &&
            items.map((item) => (
              <DomainDetails
                busy={busy}
                change={(kind, row) => execute({ kind, item: row })}
                item={item}
                key={item.id}
              />
            ))}
          <div className="flex flex-wrap gap-2">
            {cursor && (
              <Button
                className="min-h-11"
                disabled={busy}
                onClick={() => execute({ kind: "list", after: cursor })}
                variant="outline"
              >
                More domains
              </Button>
            )}
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={() => execute({ kind: "list" })}
              variant="outline"
            >
              Reload domains
            </Button>
          </div>
        </CardContent>
      </Card>
    </section>
  );
}
