"use client";

import { useAuth } from "@delulu/auth";
import {
  type BrandDomainClient,
  createBrandDomainClient,
} from "@delulu/client";
import type { AgencyView, BrandView } from "@delulu/core/domain/agency";
import { BrandSupportEmail, BrandUrl } from "@delulu/core/domain/brand";
import { Button } from "@delulu/design-system/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@delulu/design-system/components/ui/card";
import { Input } from "@delulu/design-system/components/ui/input";
import { Schema } from "effect";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { resolveAuthenticatedToken } from "@/shell/authenticated-token";
import { PageShell } from "@/shell/navigation/page-shell";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspace } from "@/shell/providers/workspace";
import { resolveApiBaseUrl } from "@/shell/public-api-client";
import {
  useMutationAtom,
  useResourceAtom,
  useResourceRegistry,
} from "@/shell/state/resources";
import { BrandDomains } from "./brand-domains";

const accentColorPattern = /^#[0-9a-fA-F]{6}$/;

const message = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "The request failed. Please try again.";

export function AgencyWithDomains() {
  const { getToken } = useAuth();
  const domains = useMemo(
    () =>
      createBrandDomainClient({
        baseUrl: resolveApiBaseUrl(),
        getToken: () => resolveAuthenticatedToken(getToken),
      }),
    [getToken]
  );
  return <AgencyClient domains={domains} />;
}

export function AgencyClient({ domains }: { domains?: BrandDomainClient }) {
  const { resources } = useApiClient();
  const registry = useResourceRegistry();
  const listResource = resources.agencies.list();
  const agencies = useResourceAtom({
    ...listResource,
    queryKey: listResource.queryKey!,
    suspense: false,
    throwOnError: false,
    retry: 0,
  });
  const create = useMutationAtom(resources.agencies.create());
  const [name, setName] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const creationKey = useRef<string | null>(null);
  const selected =
    agencies.data?.data.find((agency) => agency.id === selectedId) ??
    agencies.data?.data[0];

  const createAgency = async (event: React.FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setError(null);
    creationKey.current ??= crypto.randomUUID();
    try {
      const created = await create.mutateAsync({
        name: name.trim(),
        idempotencyKey: creationKey.current,
      });
      setSelectedId(created.id);
      setName("");
      creationKey.current = null;
      await registry.invalidateResources({ queryKey: listResource.queryKey! });
    } catch (cause) {
      setError(message(cause));
    } finally {
      setCreating(false);
    }
  };

  return (
    <PageShell
      description="Manage your agency identity and preview its brand."
      page="Agency"
      pages={["Settings"]}
    >
      <Button asChild className="min-h-11 w-fit" variant="outline">
        <Link href="/agency/customers">Manage customers</Link>
      </Button>
      <Card>
        <CardHeader>
          <CardTitle>Create an agency</CardTitle>
          <CardDescription>
            Agency settings are separate from your personal workspace.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
            onSubmit={createAgency}
          >
            <div className="flex-1 space-y-2">
              <label className="font-medium text-sm" htmlFor="agency-name">
                Agency name
              </label>
              <Input
                disabled={creating}
                id="agency-name"
                maxLength={100}
                onChange={(event) => {
                  setName(event.target.value);
                  creationKey.current = null;
                }}
                required
                value={name}
              />
            </div>
            <Button
              className="min-h-11"
              disabled={creating || agencies.isPending || !name.trim()}
              type="submit"
            >
              {creating ? "Creating agency…" : "Create agency"}
            </Button>
          </form>
          {error && (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {error}
            </p>
          )}
        </CardContent>
      </Card>
      {agencies.error ? (
        <div className="space-y-3" role="alert">
          <p>Could not load your agencies.</p>
          <Button
            className="min-h-11"
            onClick={() => agencies.refetch()}
            variant="outline"
          >
            Retry agencies
          </Button>
        </div>
      ) : agencies.data ? (
        agencies.data.data.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No agencies yet. Create your first agency to configure its brand.
          </p>
        ) : (
          <>
            <div className="space-y-2">
              <label className="font-medium text-sm" htmlFor="agency-selection">
                Agency
              </label>
              <select
                className="h-11 w-full rounded-md border bg-background px-3 text-sm"
                id="agency-selection"
                onChange={(event) => setSelectedId(event.target.value)}
                value={selected?.id}
              >
                {agencies.data.data.map((agency) => (
                  <option key={agency.id} value={agency.id}>
                    {agency.name}
                  </option>
                ))}
              </select>
            </div>
            {domains && selected?.role === "owner" && (
              <BrandDomains
                agencyId={selected.id}
                client={domains}
                key={"domains-" + selected.id}
              />
            )}
            {selected && <AgencyBrand agency={selected} key={selected.id} />}
          </>
        )
      ) : (
        <output>Loading agencies…</output>
      )}
    </PageShell>
  );
}

function AgencyBrand({ agency }: { readonly agency: AgencyView }) {
  const { resources } = useApiClient();
  const resource = resources.agencies.brand(agency.id);
  const brand = useResourceAtom({ ...resource, queryKey: resource.queryKey! });
  if (brand.error) {
    return (
      <div role="alert">
        <p>Could not load brand settings.</p>
        <Button
          className="mt-3 min-h-11"
          onClick={() => brand.refetch()}
          variant="outline"
        >
          Retry brand
        </Button>
      </div>
    );
  }
  if (!brand.data) {
    return <output>Loading brand settings…</output>;
  }
  return (
    <BrandEditor
      agency={agency}
      brand={brand.data}
      key={`${brand.data.id}:${brand.data.revision}`}
      reload={() => brand.refetch()}
    />
  );
}

function BrandEditor({
  agency,
  brand,
  reload,
}: {
  readonly agency: AgencyView;
  readonly brand: BrandView;
  readonly reload: () => Promise<unknown>;
}) {
  const { resources } = useApiClient();
  const { workspaces } = useWorkspace();
  const registry = useResourceRegistry();
  const update = useMutationAtom(resources.agencies.patchBrand(agency.id));
  const [displayName, setDisplayName] = useState(brand.displayName);
  const [accentColor, setAccentColor] = useState(brand.accentColor);
  const [published, setPublished] = useState(brand.published ?? false);
  const [links, setLinks] = useState({
    logoUrl: brand.logoUrl ?? "",
    darkLogoUrl: brand.darkLogoUrl ?? "",
    supportUrl: brand.supportUrl ?? "",
    privacyUrl: brand.privacyUrl ?? "",
    termsUrl: brand.termsUrl ?? "",
  });
  const [supportEmail, setSupportEmail] = useState(brand.supportEmail ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canManage = agency.role === "owner" || agency.role === "admin";
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    if (
      Object.values(links).some((value) => value && !Schema.is(BrandUrl)(value))
    ) {
      setError("Use public HTTPS URLs without credentials or custom ports.");
      setSaving(false);
      return;
    }
    const replyTo = supportEmail.trim();
    if (replyTo && !Schema.is(BrandSupportEmail)(replyTo)) {
      setError("Use a valid support email address, such as help@example.com.");
      setSaving(false);
      return;
    }
    try {
      await update.mutateAsync({
        expectedRevision: brand.revision,
        displayName: displayName.trim(),
        accentColor,
        published,
        logoUrl: links.logoUrl || null,
        darkLogoUrl: links.darkLogoUrl || null,
        supportUrl: links.supportUrl || null,
        privacyUrl: links.privacyUrl || null,
        termsUrl: links.termsUrl || null,
        supportEmail: replyTo || null,
      });
      await Promise.all([
        registry.invalidateResources({ queryKey: ["agencies", "list"] }),
        registry.invalidateResources({
          queryKey: ["agencies", agency.id, "funding"],
        }),
      ]);
      await Promise.all(
        workspaces
          .filter((workspace) => workspace.agencyId === agency.id)
          .map((workspace) =>
            registry.invalidateResources({
              queryKey: ["workspace", workspace.workspaceId, "brand"],
            })
          )
      );
    } catch (cause) {
      setError(message(cause));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Brand settings</CardTitle>
          <CardDescription>
            Save your appearance, then enable it for your customer workspaces
            and public welcome page.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={save}>
            <div className="space-y-2">
              <label className="font-medium text-sm" htmlFor="brand-name">
                Brand name
              </label>
              <Input
                disabled={!canManage || saving}
                id="brand-name"
                maxLength={100}
                onChange={(event) => setDisplayName(event.target.value)}
                required
                value={displayName}
              />
            </div>
            <div className="space-y-2">
              <label className="font-medium text-sm" htmlFor="brand-accent">
                Accent color
              </label>
              <Input
                disabled={!canManage || saving}
                id="brand-accent"
                maxLength={7}
                onChange={(event) => setAccentColor(event.target.value)}
                pattern="#[0-9a-fA-F]{6}"
                required
                value={accentColor}
              />
              <p className="text-muted-foreground text-sm">
                Use a six-digit hex color, such as #4f46e5.
              </p>
            </div>
            {(
              [
                ["logoUrl", "Logo URL"],
                ["darkLogoUrl", "Dark theme logo URL"],
                ["supportUrl", "Support URL"],
                ["privacyUrl", "Privacy policy URL"],
                ["termsUrl", "Terms URL"],
              ] as const
            ).map(([field, label]) => (
              <div className="space-y-2" key={field}>
                <label
                  className="font-medium text-sm"
                  htmlFor={`brand-${field}`}
                >
                  {label}
                </label>
                <Input
                  disabled={!canManage || saving}
                  id={`brand-${field}`}
                  maxLength={2048}
                  onChange={(event) =>
                    setLinks((current) => ({
                      ...current,
                      [field]: event.target.value,
                    }))
                  }
                  placeholder="https://"
                  type="url"
                  value={links[field]}
                />
              </div>
            ))}
            <div className="space-y-2">
              <label
                className="font-medium text-sm"
                htmlFor="brand-support-email"
              >
                Support email
              </label>
              <Input
                autoComplete="email"
                disabled={!canManage || saving}
                id="brand-support-email"
                maxLength={254}
                onChange={(event) => setSupportEmail(event.target.value)}
                placeholder="help@example.com"
                type="email"
                value={supportEmail}
              />
              <p className="text-muted-foreground text-sm">
                Replies to email your clients receive go here.
              </p>
            </div>
            <label
              className="flex min-h-11 items-center gap-3 text-sm"
              htmlFor="brand-published"
            >
              <input
                checked={published}
                disabled={!canManage || saving}
                id="brand-published"
                onChange={(event) => setPublished(event.target.checked)}
                type="checkbox"
              />
              Enable branded appearance and public welcome page
            </label>
            {brand.publicSlug && brand.published && (
              <a
                className="inline-flex min-h-11 items-center text-sm underline"
                href={`/b/${brand.publicSlug}`}
                rel="noreferrer"
                target="_blank"
              >
                Open brand welcome page
              </a>
            )}
            {canManage ? (
              <Button
                className="min-h-11"
                disabled={saving || !displayName.trim()}
                type="submit"
              >
                {saving ? "Saving brand…" : "Save brand"}
              </Button>
            ) : (
              <p className="text-muted-foreground text-sm">
                An agency owner or administrator can change these settings.
              </p>
            )}
            {error && (
              <div className="space-y-3" role="alert">
                <p className="text-destructive text-sm">{error}</p>
                <Button
                  className="min-h-11"
                  onClick={() => reload()}
                  type="button"
                  variant="outline"
                >
                  Reload latest settings
                </Button>
              </div>
            )}
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Brand preview</CardTitle>
          <CardDescription>Dashboard appearance</CardDescription>
        </CardHeader>
        <CardContent>
          <section
            aria-label="Brand preview"
            className="overflow-hidden rounded-lg border"
          >
            <div
              className="h-3"
              style={{
                backgroundColor: accentColorPattern.test(accentColor)
                  ? accentColor
                  : brand.accentColor,
              }}
            />
            <div className="space-y-4 p-6">
              <p className="break-words font-semibold text-lg">
                {displayName || "Your brand"}
              </p>
              <p className="text-muted-foreground text-sm">
                Your publishing dashboard
              </p>
              <div className="rounded-md border bg-muted/30 p-4 text-sm">
                Plan content and manage connected accounts.
              </div>
            </div>
          </section>
          <p className="mt-3 text-muted-foreground text-sm">
            Saved revision {brand.revision}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
