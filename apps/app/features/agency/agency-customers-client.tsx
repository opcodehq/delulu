"use client";

import type { AgencyView } from "@delulu/core/domain/agency";
import type { CustomerAccessRole } from "@delulu/core/domain/agency-customer";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import Link from "next/link";
import { useRef, useState } from "react";
import { PageShell } from "@/shell/navigation/page-shell";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspace } from "@/shell/providers/workspace";
import {
  useMutationAtom,
  useResourceAtom,
  useResourceRegistry,
} from "@/shell/state/resources";

const message = (cause: unknown) =>
  cause instanceof Error
    ? cause.message
    : "The request failed. Please try again.";

export function AgencyCustomersClient() {
  const { resources } = useApiClient();
  const agencies = useResourceAtom({
    ...resources.agencies.list(),
    suspense: false,
    throwOnError: false,
    retry: 0,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected =
    agencies.data?.data.find((item) => item.id === selectedId) ??
    agencies.data?.data[0];
  return (
    <PageShell
      description="Create agency-owned customer workspaces and assign explicit access."
      page="Customers"
      pages={["Agency"]}
    >
      <Link
        className="inline-flex min-h-11 items-center underline"
        href="/agency"
      >
        Agency settings
      </Link>
      {agencies.error ? (
        <div role="alert">
          <p>Could not load agencies.</p>
          <Button className="min-h-11" onClick={() => agencies.refetch()}>
            Retry agencies
          </Button>
        </div>
      ) : agencies.data ? (
        selected ? (
          <>
            <label className="space-y-2">
              Agency
              <select
                aria-label="Agency"
                className="block h-11 w-full rounded-md border bg-background px-3"
                onChange={(event) => setSelectedId(event.target.value)}
                value={selected.id}
              >
                {agencies.data.data.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            {selected.role === "owner" || selected.role === "admin" ? (
              <CustomerManagement agency={selected} key={selected.id} />
            ) : (
              <p>An agency owner or administrator manages customer access.</p>
            )}
          </>
        ) : (
          <p>Create an agency in agency settings to add customers.</p>
        )
      ) : (
        <output>Loading agencies…</output>
      )}
    </PageShell>
  );
}

function CustomerManagement({ agency }: { readonly agency: AgencyView }) {
  const { resources } = useApiClient();
  const registry = useResourceRegistry();
  const workspace = useWorkspace();
  const customers = useResourceAtom({
    ...resources.agencyCustomers.list(agency.id),
    suspense: false,
    throwOnError: false,
    retry: 0,
  });
  const grants = useResourceAtom({
    ...resources.agencyCustomers.access(agency.id),
    suspense: false,
    throwOnError: false,
    retry: 0,
  });
  const invitations = useResourceAtom({
    ...resources.agencyCustomers.invitations(agency.id),
    suspense: false,
    throwOnError: false,
    retry: 0,
  });
  const create = useMutationAtom(resources.agencyCustomers.create(agency.id));
  const invite = useMutationAtom(resources.agencyCustomers.invite(agency.id));
  const revokeAccess = useMutationAtom(
    resources.agencyCustomers.revokeAccess(agency.id)
  );
  const revokeInvitation = useMutationAtom(
    resources.agencyCustomers.revokeInvitation(agency.id)
  );
  const [name, setName] = useState("");
  const [creatorAccess, setCreatorAccess] = useState(true);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<typeof CustomerAccessRole.Type>("editor");
  const [scope, setScope] = useState<"all" | "selected">("selected");
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invitationLink, setInvitationLink] = useState<string | null>(null);
  const creationKey = useRef<string | null>(null);
  const refresh = async () => {
    await registry.invalidateResources({
      queryKey: ["agencyCustomers", agency.id],
    });
    await workspace.refetch();
  };
  const mutate = async (operation: () => Promise<unknown>) => {
    setPending(true);
    setError(null);
    try {
      await operation();
      await refresh();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setPending(false);
    }
  };
  const createCustomer = (event: React.FormEvent) => {
    event.preventDefault();
    creationKey.current ??= crypto.randomUUID();
    return mutate(async () => {
      await create.mutateAsync({
        name: name.trim(),
        idempotencyKey: creationKey.current!,
        grantCreatorAccess: creatorAccess,
      });
      setName("");
      creationKey.current = null;
    });
  };
  const createInvitation = (event: React.FormEvent) => {
    event.preventDefault();
    return mutate(async () => {
      const result = await invite.mutateAsync({
        email,
        role,
        scope,
        workspaceIds: scope === "all" ? [] : selection,
      });
      setInvitationLink(
        `${location.origin}/agency/invitations?token=${encodeURIComponent(result.token)}`
      );
    });
  };
  return (
    <div className="space-y-6">
      <output className="block rounded-md border bg-muted/30 p-4">
        {customers.data?.billingStatus === "active"
          ? "Agency billing is active. Publishing and connected accounts use this agency's plan."
          : "Agency billing needs activation. Customer setup and invitations are available; publishing and account connections require agency activation. Customers do not need to buy a personal plan."}
      </output>
      <Link
        className="inline-flex min-h-11 items-center underline"
        href="/agency/billing"
      >
        Manage agency billing
      </Link>
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      <section className="space-y-4 rounded-lg border p-6">
        <h2 className="font-semibold text-lg">Create a customer</h2>
        <form className="space-y-3" onSubmit={createCustomer}>
          <label className="block space-y-2" htmlFor="customer-name">
            Customer name
            <Input
              disabled={pending}
              id="customer-name"
              maxLength={100}
              onChange={(event) => {
                setName(event.target.value);
                creationKey.current = null;
              }}
              required
              value={name}
            />
          </label>
          <label className="flex min-h-11 items-center gap-3">
            <input
              checked={creatorAccess}
              disabled={pending}
              onChange={(event) => {
                setCreatorAccess(event.target.checked);
                creationKey.current = null;
              }}
              type="checkbox"
            />
            Give me administrator access to this customer's workspace
          </label>
          <Button
            className="min-h-11"
            disabled={pending || !name.trim()}
            type="submit"
          >
            Create customer
          </Button>
        </form>
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold text-lg">Customer workspaces</h2>
        {customers.error ? (
          <div role="alert">
            <p>Could not load customers.</p>
            <Button className="min-h-11" onClick={() => customers.refetch()}>
              Retry customers
            </Button>
          </div>
        ) : customers.data ? (
          customers.data.data.length === 0 ? (
            <p>No customers yet.</p>
          ) : (
            <ul className="space-y-2">
              {customers.data.data.map((item) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-4"
                  key={item.id}
                >
                  <span className="break-words">{item.name}</span>
                  <span className="text-muted-foreground text-sm">
                    Agency billing: {item.billingStatus}
                  </span>
                </li>
              ))}
            </ul>
          )
        ) : (
          <output>Loading customers…</output>
        )}
      </section>
      <section className="space-y-4 rounded-lg border p-6">
        <h2 className="font-semibold text-lg">Invite to customer workspaces</h2>
        <form className="space-y-4" onSubmit={createInvitation}>
          <label className="block space-y-2" htmlFor="customer-email">
            Recipient email
            <Input
              disabled={pending}
              id="customer-email"
              onChange={(event) => setEmail(event.target.value)}
              required
              type="email"
              value={email}
            />
          </label>
          <label className="block space-y-2">
            Customer role
            <select
              className="block h-11 w-full rounded-md border bg-background px-3"
              disabled={pending}
              onChange={(event) =>
                setRole(event.target.value as typeof CustomerAccessRole.Type)
              }
              value={role}
            >
              <option value="editor">Member (content editor)</option>
              <option value="approver">Approver (review only)</option>
              <option value="viewer">Viewer</option>
              <option value="admin">Administrator</option>
            </select>
          </label>
          <label className="block space-y-2">
            Customer scope
            <select
              className="block h-11 w-full rounded-md border bg-background px-3"
              disabled={pending}
              onChange={(event) =>
                setScope(event.target.value as "all" | "selected")
              }
              value={scope}
            >
              <option value="selected">Selected customers</option>
              <option value="all">
                All current and future customers in this agency
              </option>
            </select>
          </label>
          {scope === "selected" && (
            <fieldset className="space-y-2">
              <legend className="font-medium">Assigned customers</legend>
              {customers.data?.data.map((item) => (
                <label
                  className="flex min-h-11 items-center gap-3"
                  key={item.id}
                >
                  <input
                    checked={selection.includes(item.id)}
                    disabled={pending}
                    onChange={(event) =>
                      setSelection((previous) =>
                        event.target.checked
                          ? [...previous, item.id]
                          : previous.filter((id) => id !== item.id)
                      )
                    }
                    type="checkbox"
                  />
                  {item.name}
                </label>
              ))}
            </fieldset>
          )}
          <Button
            className="min-h-11"
            disabled={
              pending ||
              !email ||
              (scope === "selected" && selection.length === 0)
            }
            type="submit"
          >
            Create invitation link
          </Button>
        </form>
        {invitationLink && (
          <label className="block space-y-2" htmlFor="customer-invitation-link">
            Invitation link
            <Input
              aria-label="Invitation link"
              id="customer-invitation-link"
              readOnly
              value={invitationLink}
            />
            <span className="block text-muted-foreground text-sm">
              Share this link with the recipient. It expires in seven days and
              requires their verified email.
            </span>
          </label>
        )}
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold text-lg">Invitations</h2>
        {invitations.error ? (
          <Button className="min-h-11" onClick={() => invitations.refetch()}>
            Retry invitations
          </Button>
        ) : (
          invitations.data?.data.map((item) => (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-4"
              key={item.id}
            >
              <span>
                {item.email} · {item.role} ·{" "}
                {item.acceptedAt
                  ? "Accepted"
                  : item.revokedAt
                    ? "Revoked"
                    : "Pending"}
              </span>
              {!(item.acceptedAt || item.revokedAt) && (
                <Button
                  className="min-h-11"
                  disabled={pending}
                  onClick={() =>
                    mutate(() => revokeInvitation.mutateAsync(item.id))
                  }
                  variant="outline"
                >
                  Revoke invitation for {item.email}
                </Button>
              )}
            </div>
          ))
        )}
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold text-lg">Customer access grants</h2>
        {grants.error ? (
          <Button className="min-h-11" onClick={() => grants.refetch()}>
            Retry access grants
          </Button>
        ) : (
          grants.data?.data.map((item) => (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-4"
              key={item.id}
            >
              <span>
                {item.displayName} · {item.role} ·{" "}
                {item.scope === "all"
                  ? "All customers"
                  : `${item.workspaceIds.length} selected customers`}
                {item.revokedAt ? " · Revoked" : ""}
              </span>
              {!item.revokedAt && (
                <Button
                  className="min-h-11"
                  disabled={pending}
                  onClick={() =>
                    mutate(() => revokeAccess.mutateAsync(item.id))
                  }
                  variant="outline"
                >
                  Revoke {item.role} access
                </Button>
              )}
            </div>
          ))
        )}
      </section>
    </div>
  );
}
