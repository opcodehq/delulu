"use client";

import { runEffect, workspaceKeys } from "@delulu/client";
import type {
  ArticlePublicationOptions,
  CmsAuthorizationProvider,
  CmsConnectionView,
  CmsDestinationChoices,
  CmsProvider,
  WixTermPage,
} from "@delulu/core/domain/article";
import { wixTermFields, wixTermIssue } from "@delulu/core/publishing/wix";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Textarea } from "@delulu/design-system/components/ui/textarea";
import { useEffect, useId, useRef, useState } from "react";
import { useApiClient } from "@/shell/providers/api-client";
import { useResourceRegistry } from "@/shell/state/resources";

export const selectClass =
  "min-h-11 w-full rounded-md border bg-background px-3 text-sm";
export const errorMessage = (cause: unknown) =>
  cause instanceof Error
    ? cause.message
    : "The request failed. Please try again.";
export const providerLabel: Record<CmsProvider, string> = {
  wordpress_self_hosted: "WordPress",
  wordpress_com: "WordPress.com",
  shopify: "Shopify",
  wix: "Wix",
  webflow: "Webflow",
};
export const remoteIdLabel: Record<CmsProvider, string> = {
  wordpress_self_hosted: "WordPress post ID",
  wordpress_com: "WordPress post ID",
  shopify: "Shopify article ID",
  wix: "Wix draft post ID",
  webflow: "Webflow item ID",
};
const callbackProviders = ["wordpress", "shopify", "wix", "webflow"] as const;
type CallbackProvider = (typeof callbackProviders)[number];
const oauthKey = (provider: CallbackProvider) => "cms.oauth." + provider;

export function redirectToCms(
  provider: CallbackProvider,
  workspaceId: string,
  url: string
) {
  const params = new URL(url).searchParams;
  const state =
    provider === "wix"
      ? new URL(params.get("postInstallationUrl") ?? "").searchParams.get(
          "state"
        )
      : params.get("state");
  if (!state) {
    throw new Error("Could not start the connection. Try again.");
  }
  sessionStorage.setItem(
    oauthKey(provider),
    JSON.stringify({ workspaceId, state })
  );
  location.assign(url);
}

const useInvalidateConnections = (workspaceId: string) => {
  const registry = useResourceRegistry();
  return () =>
    registry.invalidateResources({
      queryKey: workspaceKeys.resource(workspaceId, "cms-connections"),
    });
};

/** Starts a provider install/authorization and remembers which workspace it belongs to. */
export function ConnectProviders({
  workspaceId,
  available,
}: {
  workspaceId: string;
  available: Record<CmsAuthorizationProvider, boolean>;
}) {
  const prefix = useId();
  const { client } = useApiClient();
  const [shop, setShop] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const begin = async (provider: CmsAuthorizationProvider) => {
    setBusy(true);
    setError(null);
    try {
      const result = await runEffect(
        client.cmsConnections.beginAuthorization({
          params: { workspaceId, provider },
          payload: provider === "shopify" ? { shop } : {},
        })
      );
      redirectToCms(provider, workspaceId, result.url);
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };
  return (
    <fieldset className="space-y-3 rounded-md border p-4" disabled={busy}>
      <legend className="px-1 text-sm">Connect a store or site</legend>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          begin("shopify");
        }}
      >
        <label className="block flex-1 space-y-1" htmlFor={`${prefix}-shop`}>
          <span className="text-sm">Shopify store address</span>
          <Input
            autoComplete="off"
            disabled={!available.shopify}
            id={`${prefix}-shop`}
            onChange={(event) => setShop(event.target.value)}
            placeholder="your-store.myshopify.com"
            required
            value={shop}
          />
        </label>
        <Button
          className="min-h-11"
          disabled={!(available.shopify && shop.trim())}
          type="submit"
          variant="outline"
        >
          Connect Shopify
        </Button>
      </form>
      <div className="flex flex-wrap gap-2">
        <Button
          className="min-h-11"
          disabled={!available.wix}
          onClick={() => begin("wix")}
          variant="outline"
        >
          Connect Wix
        </Button>
        <Button
          className="min-h-11"
          disabled={!available.webflow}
          onClick={() => begin("webflow")}
          variant="outline"
        >
          Connect Webflow
        </Button>
      </div>
      {Object.values(available).some((configured) => !configured) && (
        <p className="text-muted-foreground text-sm">
          Unavailable providers are not configured on this installation.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}

/**
 * Completes a callback only on the matching provider route. A Webflow grant
 * covering several sites asks which site to connect.
 */
export function AuthorizationCallback({
  workspaceId,
}: {
  workspaceId: string;
}) {
  const { client } = useApiClient();
  const invalidate = useInvalidateConnections(workspaceId);
  const handled = useRef(false);
  const [pending, setPending] = useState<{
    provider: CmsAuthorizationProvider;
    query: string;
    sites: readonly { id: string; name: string }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const complete = async (
    provider: CallbackProvider,
    query: string,
    siteId?: string
  ) => {
    setBusy(true);
    setError(null);
    try {
      if (provider === "wordpress") {
        const params = new URLSearchParams(query);
        const code = params.get("code");
        const state = params.get("state");
        if (!(code && state) || params.getAll("code").length !== 1) {
          throw new Error(
            "WordPress.com authorization was incomplete. Reconnect to continue."
          );
        }
        await runEffect(
          client.cmsConnections.completeWordPressCom({
            params: { workspaceId },
            payload: { state, code },
          })
        );
        await invalidate();
        return;
      }
      const result = await runEffect(
        client.cmsConnections.completeAuthorization({
          params: { workspaceId, provider },
          payload: siteId === undefined ? { query } : { query, siteId },
        })
      );
      // Site selection needs only the single-use grant reference. Drop the authorization code.
      const state = new URLSearchParams(query).get("state");
      setPending(
        result.connection || !state
          ? null
          : {
              provider,
              query: new URLSearchParams({ state }).toString(),
              sites: result.sites,
            }
      );
      await invalidate();
    } catch (cause) {
      setPending(null);
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    const provider = callbackProviders.find(
      (candidate) =>
        location.pathname === "/articles/" + candidate + "-callback"
    );
    const query = location.search.slice(1);
    if (!(provider && query) || handled.current) {
      return;
    }
    handled.current = true;
    history.replaceState(null, "", location.pathname);
    const params = new URLSearchParams(query);
    const state = params.get("state");
    const key = oauthKey(provider);
    if (
      !state ||
      params.getAll("state").length !== 1 ||
      sessionStorage.getItem(key) !== JSON.stringify({ workspaceId, state })
    ) {
      setError(
        "This callback does not match a pending connection in this workspace. Start again."
      );
      return;
    }
    sessionStorage.removeItem(key);
    if (params.has("error")) {
      setError("Authorization was not completed. Reconnect to continue.");
      return;
    }
    complete(provider, query);
  }, [workspaceId]);
  if (!(pending || error || busy)) {
    return null;
  }
  return (
    <div className="space-y-3 rounded-md border p-4">
      {busy && <output>Finishing the connection…</output>}
      {error && <p role="alert">{error}</p>}
      {pending && (
        <fieldset className="space-y-2" disabled={busy}>
          <legend className="font-medium text-sm">
            Choose the Webflow site to connect
          </legend>
          {pending.sites.map((site) => (
            <Button
              className="min-h-11"
              key={site.id}
              onClick={() => complete(pending.provider, pending.query, site.id)}
              variant="outline"
            >
              Connect {site.name}
            </Button>
          ))}
        </fieldset>
      )}
    </div>
  );
}

/** Chooses the blog/author (Shopify), author (Wix) or collection and field mapping (Webflow). */
export function DestinationSetup({
  workspaceId,
  connection,
  onDone,
}: {
  workspaceId: string;
  connection: CmsConnectionView;
  onDone: () => void;
}) {
  const prefix = useId();
  const { client } = useApiClient();
  const invalidate = useInvalidateConnections(workspaceId);
  const [choices, setChoices] = useState<CmsDestinationChoices | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [primary, setPrimary] = useState("");
  const [author, setAuthor] = useState("");
  const [body, setBody] = useState("");
  const [summary, setSummary] = useState("");
  const [image, setImage] = useState("");
  const load = async (collectionId?: string) => {
    setBusy(true);
    setError(null);
    try {
      setChoices(
        await runEffect(
          client.cmsConnections.destinationChoices({
            params: { workspaceId, id: connection.id },
            query: collectionId === undefined ? {} : { collectionId },
          })
        )
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    load();
  }, [connection.id]);
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!choices) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await runEffect(
        client.cmsConnections.configureDestination({
          params: { workspaceId, id: connection.id },
          payload:
            choices.provider === "shopify"
              ? { provider: "shopify", blogId: primary, authorName: author }
              : choices.provider === "wix"
                ? { provider: "wix", memberId: primary }
                : {
                    provider: "webflow",
                    collectionId: primary,
                    bodyField: body,
                    ...(summary ? { summaryField: summary } : {}),
                    ...(image ? { imageField: image } : {}),
                  },
        })
      );
      await invalidate();
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const fieldsOf = (types: readonly string[]) =>
    choices?.provider === "webflow"
      ? choices.fields.filter(
          (field) =>
            types.includes(field.type) &&
            field.slug !== "name" &&
            field.slug !== "slug"
        )
      : [];
  const primaryOptions =
    choices?.provider === "shopify"
      ? choices.blogs
      : choices?.provider === "wix"
        ? choices.members
        : (choices?.collections ?? []);
  const primaryLabel =
    choices?.provider === "shopify"
      ? "Blog"
      : choices?.provider === "wix"
        ? "Post author (site member)"
        : "Collection";
  return (
    <form className="space-y-3 rounded-md border p-4" onSubmit={save}>
      <fieldset className="space-y-3" disabled={busy}>
        <legend className="px-1 font-medium text-sm">
          Set up {connection.name}
        </legend>
        {busy && !choices && <output>Loading choices…</output>}
        {choices && (
          <>
            <label className="block space-y-1">
              <span className="text-sm">{primaryLabel}</span>
              <select
                aria-label={primaryLabel}
                className={selectClass}
                onChange={(event) => {
                  setPrimary(event.target.value);
                  if (choices.provider === "webflow" && event.target.value) {
                    setBody("");
                    setSummary("");
                    setImage("");
                    load(event.target.value);
                  }
                }}
                required
                value={primary}
              >
                <option value="">Choose…</option>
                {primaryOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>
            {choices.provider === "shopify" && (
              <label className="block space-y-1" htmlFor={`${prefix}-author`}>
                <span className="text-sm">Default author name</span>
                <Input
                  id={`${prefix}-author`}
                  maxLength={255}
                  onChange={(event) => setAuthor(event.target.value)}
                  required
                  value={author}
                />
              </label>
            )}
            {choices.provider === "webflow" && primary && (
              <>
                <p className="text-muted-foreground text-sm">
                  The article title and slug use the collection's Name and Slug
                  fields. Map the remaining article fields explicitly.
                </p>
                {(
                  [
                    [
                      "Article body (rich text)",
                      body,
                      setBody,
                      ["RichText"],
                      true,
                    ],
                    [
                      "Summary (optional)",
                      summary,
                      setSummary,
                      ["PlainText", "RichText"],
                      false,
                    ],
                    [
                      "Featured image (optional)",
                      image,
                      setImage,
                      ["Image"],
                      false,
                    ],
                  ] as const
                ).map(([label, value, setValue, types, required]) => (
                  <label className="block space-y-1" key={label}>
                    <span className="text-sm">{label}</span>
                    <select
                      aria-label={label}
                      className={selectClass}
                      onChange={(event) => setValue(event.target.value)}
                      required={required}
                      value={value}
                    >
                      <option value="">
                        {required ? "Choose a field" : "Not mapped"}
                      </option>
                      {fieldsOf(types).map((field) => (
                        <option key={field.slug} value={field.slug}>
                          {field.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button className="min-h-11" disabled={!choices} type="submit">
            Save destination
          </Button>
          <Button
            className="min-h-11"
            onClick={onDone}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

const providerFamily = (provider: CmsProvider | undefined) =>
  provider === "shopify" || provider === "wix" || provider === "webflow"
    ? provider
    : "wordpress";

/** Default options for a destination; WordPress keeps its untagged option shape. */
export const defaultOptions = (
  provider: CmsProvider | undefined
): ArticlePublicationOptions => {
  const family = providerFamily(provider);
  return family === "wordpress"
    ? { status: "draft" }
    : { provider: family, status: "draft" };
};

interface WixSite {
  workspaceId: string;
  id: string;
}

function WixTermPicker({
  spec,
  site,
  ids,
  onChange,
  prefix,
}: {
  spec: (typeof wixTermFields)[number];
  site?: WixSite;
  ids: readonly string[];
  onChange: (ids: string[] | undefined) => void;
  prefix: string;
}) {
  const { client } = useApiClient();
  const { field, label, name, limit } = spec;
  const input = useRef<HTMLTextAreaElement>(null);
  const [page, setPage] = useState<WixTermPage>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const invalid = ids.length > 0 && !!wixTermIssue(ids, limit);
  const change = (raw: string) => {
    const values = raw.trim()
      ? raw.split(",").map((id) => id.trim().toLowerCase())
      : undefined;
    if (input.current) {
      input.current.value = raw;
      input.current.setCustomValidity(
        values ? (wixTermIssue(values, limit) ?? "") : ""
      );
    }
    onChange(values);
  };
  async function browse() {
    if (!site || busy || page?.nextOffset === null) {
      return;
    }
    const offset = page?.nextOffset ?? 0;
    setBusy(true);
    setError("");
    try {
      const result = await runEffect(
        client.cmsConnections.destinationChoices({
          params: site,
          query: { wixTerms: name, offset },
        })
      );
      const next = result.provider === "wix" ? result.terms : undefined;
      if (
        !next ||
        next.kind !== name ||
        next.offset !== offset ||
        (next.nextOffset !== null && next.nextOffset <= offset)
      ) {
        throw new Error("Unexpected Wix response.");
      }
      const items = new Map(
        [...(page?.items ?? []), ...next.items].map((item) => [item.id, item])
      );
      setPage({ ...next, items: Array.from(items.values()) });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-1">
      <label className="text-sm" htmlFor={prefix + field}>
        {label} <span className="text-muted-foreground">(up to {limit})</span>
      </label>
      <Textarea
        aria-describedby={prefix + "-terms"}
        aria-label={label}
        className="max-h-48 font-mono"
        defaultValue={ids.join(", ")}
        id={prefix + field}
        onChange={(event) => change(event.currentTarget.value)}
        ref={input}
        spellCheck={false}
      />
      {site && (
        <>
          {page && (
            <div className="max-h-48 overflow-y-auto text-sm">
              {page.items.length === 0 && <p>No {name} on this site.</p>}
              {page.items.map((item) => {
                const checked = ids.includes(item.id);
                return (
                  <label
                    className="wrap-anywhere flex min-h-11 items-center gap-2"
                    key={item.id}
                  >
                    <input
                      checked={checked}
                      disabled={invalid || (!checked && ids.length >= limit)}
                      onChange={() =>
                        change(
                          (checked
                            ? ids.filter((id) => id !== item.id)
                            : [...ids, item.id]
                          ).join(", ")
                        )
                      }
                      type="checkbox"
                    />
                    {item.name}
                  </label>
                );
              })}
            </div>
          )}
          {page?.nextOffset !== null && (
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={browse}
              type="button"
              variant="outline"
            >
              {busy ? "Loading" : page ? "More" : "Browse"} {name}
            </Button>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}

export function PublicationOptionsFields({
  wixSite,
  provider,
  value,
  onChange,
  images,
}: {
  wixSite?: WixSite;
  provider: CmsProvider | undefined;
  value: ArticlePublicationOptions;
  onChange: (value: ArticlePublicationOptions) => void;
  images: readonly { id: string; url: string }[];
}) {
  const prefix = useId();
  const family = providerFamily(provider);
  const statusLabel =
    family === "wordpress"
      ? "WordPress status"
      : `${providerLabel[provider ?? "shopify"]} status`;
  const tagged = "provider" in value ? value : null;
  const update = (patch: Record<string, unknown>) => {
    const next: Record<string, unknown> = { ...value, ...patch };
    for (const [key, item] of Object.entries(next)) {
      if (item === undefined || item === "") {
        delete next[key];
      }
    }
    onChange(next as ArticlePublicationOptions);
  };
  return (
    <>
      <label className="block space-y-1">
        <span className="text-sm">{statusLabel}</span>
        <select
          aria-label={statusLabel}
          className={selectClass}
          onChange={(event) => update({ status: event.target.value })}
          value={value.status}
        >
          {family === "wordpress" ? (
            <>
              <option value="draft">Draft</option>
              <option value="publish">Published</option>
              <option value="private">Private</option>
            </>
          ) : (
            <>
              <option value="draft">
                {family === "webflow" ? "Staged draft" : "Draft"}
              </option>
              <option value="published">
                {family === "webflow" ? "Published live" : "Published"}
              </option>
            </>
          )}
        </select>
      </label>
      {!("provider" in value) && (
        <details className="space-y-3">
          <summary className="cursor-pointer py-3 text-sm">
            WordPress post details
          </summary>
          <p className="text-muted-foreground text-sm">
            Use IDs from the selected WordPress site. Leave fields blank to keep
            the site's defaults or existing values.
          </p>
          <label className="block space-y-1" htmlFor={prefix + "-wp-slug"}>
            <span className="text-sm">Post slug</span>
            <Input
              id={prefix + "-wp-slug"}
              maxLength={200}
              onChange={(event) => update({ slug: event.target.value })}
              value={value.slug ?? ""}
            />
          </label>
          {(["authorId", "featuredMediaId"] as const).map((field) => (
            <label
              className="block space-y-1"
              htmlFor={prefix + field}
              key={field}
            >
              <span className="text-sm">
                {field === "authorId" ? "Author ID" : "Featured media ID"}
              </span>
              <Input
                defaultValue={value[field]}
                id={prefix + field}
                inputMode="numeric"
                onChange={(event) =>
                  update({
                    [field]: event.target.value
                      ? Number(event.target.value)
                      : undefined,
                  })
                }
                pattern="[1-9][0-9]{0,14}"
              />
            </label>
          ))}
          {(["categories", "tags"] as const).map((field) => (
            <label
              className="block space-y-1"
              htmlFor={prefix + field}
              key={field}
            >
              <span className="text-sm">
                {field === "categories" ? "Category IDs" : "Tag IDs"}, separated
                by commas
              </span>
              <Input
                defaultValue={value[field]?.join(", ")}
                id={prefix + field}
                onChange={(event) =>
                  update({
                    [field]: event.target.value
                      ? event.target.value.split(",").map(Number)
                      : undefined,
                  })
                }
                pattern="[1-9][0-9]{0,14}(, *[1-9][0-9]{0,14})*"
              />
            </label>
          ))}
        </details>
      )}
      {tagged && (
        <label className="block space-y-1" htmlFor={`${prefix}-slug`}>
          <span className="text-sm">
            {family === "shopify" ? "Handle" : "Slug"} (optional)
          </span>
          <Input
            id={`${prefix}-slug`}
            maxLength={100}
            onChange={(event) =>
              update(
                family === "shopify"
                  ? { handle: event.target.value }
                  : { slug: event.target.value }
              )
            }
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            value={
              (tagged.provider === "shopify" ? tagged.handle : tagged.slug) ??
              ""
            }
          />
        </label>
      )}
      {tagged?.provider === "wix" && (
        <div className="space-y-3">
          <p className="text-muted-foreground text-sm" id={prefix + "-terms"}>
            Optional. Use IDs from this Wix blog, separated by commas.
          </p>
          {wixTermFields.map((spec) => (
            <WixTermPicker
              ids={tagged[spec.field] ?? []}
              key={spec.field}
              onChange={(ids) => update({ [spec.field]: ids })}
              prefix={prefix}
              site={wixSite}
              spec={spec}
            />
          ))}
        </div>
      )}
      {tagged?.provider === "shopify" && (
        <>
          <label className="block space-y-1" htmlFor={`${prefix}-author`}>
            <span className="text-sm">Author (optional)</span>
            <Input
              id={`${prefix}-author`}
              maxLength={255}
              onChange={(event) => update({ authorName: event.target.value })}
              value={tagged.authorName ?? ""}
            />
          </label>
          <label className="block space-y-1" htmlFor={`${prefix}-tags`}>
            <span className="text-sm">Tags, separated by commas</span>
            <Input
              id={`${prefix}-tags`}
              onChange={(event) => {
                const tags = event.target.value
                  .split(",")
                  .map((tag) => tag.trim())
                  .filter(Boolean);
                update({ tags: tags.length > 0 ? tags : undefined });
              }}
              value={tagged.tags?.join(", ") ?? ""}
            />
          </label>
        </>
      )}
      {tagged && (
        <>
          <label className="block space-y-1">
            <span className="text-sm">Featured image (optional)</span>
            <select
              aria-label="Featured image"
              className={selectClass}
              onChange={(event) =>
                update({
                  featuredImage: event.target.value
                    ? { mediaId: event.target.value }
                    : undefined,
                })
              }
              value={tagged.featuredImage?.mediaId ?? ""}
            >
              <option value="">No featured image</option>
              {images.map((image, index) => (
                <option key={image.id} value={image.id}>
                  Image {index + 1}
                </option>
              ))}
            </select>
          </label>
          {tagged.featuredImage && (
            <label className="block space-y-1" htmlFor={`${prefix}-alt`}>
              <span className="text-sm">Featured image alt text</span>
              <Input
                id={`${prefix}-alt`}
                maxLength={500}
                onChange={(event) =>
                  update({
                    featuredImage: {
                      mediaId: tagged.featuredImage!.mediaId,
                      ...(event.target.value
                        ? { altText: event.target.value }
                        : {}),
                    },
                  })
                }
                value={tagged.featuredImage.altText ?? ""}
              />
            </label>
          )}
        </>
      )}
    </>
  );
}
