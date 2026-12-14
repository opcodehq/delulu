"use client";

import { runEffect, workspaceKeys } from "@delulu/client";
import type {
  ArticlePublicationOptions,
  ArticleView,
  CmsConnectionView,
} from "@delulu/core/domain/article";
import type { ArticleContent } from "@delulu/core/domain/content";
import { wixTermFields } from "@delulu/core/publishing/wix";
import { Button } from "@delulu/design-system/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@delulu/design-system/components/ui/card";
import { Input } from "@delulu/design-system/components/ui/input";
import { Textarea } from "@delulu/design-system/components/ui/textarea";
import { useId, useRef, useState } from "react";
import { PageShell } from "@/shell/navigation/page-shell";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspaceSelection } from "@/shell/providers/workspace";
import { useResourceAtom, useResourceRegistry } from "@/shell/state/resources";
import { usePermissions } from "@/shell/use-permissions";
import { ArticlePreview } from "./article-preview";
import {
  AuthorizationCallback,
  ConnectProviders,
  DestinationSetup,
  defaultOptions,
  errorMessage as message,
  PublicationOptionsFields,
  providerLabel,
  redirectToCms,
  remoteIdLabel,
  selectClass,
} from "./destinations";
import { DocumentEditor } from "./document-editor";
export function ArticlesClient() {
  const { workspaceId } = useWorkspaceSelection();
  return (
    <PageShell
      description="Write articles and publish selected revisions to your sites."
      page="Articles"
      pages={["Publishing"]}
    >
      {workspaceId ? (
        <WorkspaceArticles key={workspaceId} workspaceId={workspaceId} />
      ) : (
        <output>Select a workspace to view articles.</output>
      )}
    </PageShell>
  );
}

function WorkspaceArticles({ workspaceId }: { workspaceId: string }) {
  const { client, resources } = useApiClient();
  const registry = useResourceRegistry();
  const permissions = usePermissions();
  const [pages, setPages] = useState<string[]>([]);
  const articles = useResourceAtom({
    ...resources.articles.list(workspaceId, pages.at(-1)),
    suspense: false,
    throwOnError: false,
    retry: 0,
    refetchInterval: 10_000,
  });
  const connections = useResourceAtom({
    ...resources.cmsConnections.list(workspaceId),
    enabled: permissions.canViewAccounts,
    suspense: false,
    throwOnError: false,
    retry: 0,
  });
  const media = useResourceAtom({
    ...resources.media.list(workspaceId),
    enabled: true,
    suspense: false,
    throwOnError: false,
    retry: 0,
  });
  const [draft, setDraft] = useState<ArticleView>();
  const [isNew, setIsNew] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [remoteIds, setRemoteIds] = useState<Record<string, string>>({});
  const [settingUp, setSettingUp] = useState<string | null>(null);
  const refresh = () =>
    registry.invalidateResources({
      queryKey: workspaceKeys.resource(workspaceId, "articles"),
    });
  const perform = async (action: () => Promise<unknown>) => {
    setError(null);
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  };
  const listed = articles.data?.data.find(
    (article) => article.id === draft?.id
  );
  // Keep receipts current when the editor stays open on another page.
  const detail = useResourceAtom({
    ...resources.articles.get(workspaceId, draft?.id ?? ""),
    enabled: Boolean(draft && articles.data && !listed),
    suspense: false,
    throwOnError: false,
    retry: 0,
    refetchInterval: 10_000,
  });
  const latest = listed ?? detail.data;
  const selected =
    draft &&
    latest?.id === draft.id &&
    latest.draftVersion >= draft.draftVersion
      ? { ...draft, publications: latest.publications }
      : draft;
  const next = articles.data?.nextCursor;
  const images =
    media.data?.data.filter(
      (item) => item.mediaType === "image" && item.status === "ready"
    ) ?? [];
  const connectionById = new Map(
    (connections.data?.data ?? []).map((connection) => [
      connection.id,
      connection,
    ])
  );
  return (
    <div className="space-y-6">
      {permissions.canManageSocials && (
        <AuthorizationCallback workspaceId={workspaceId} />
      )}
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      {articles.error ? (
        <div role="alert">
          <p>Could not load articles.</p>
          <Button
            className="min-h-11"
            onClick={() => articles.refetch()}
            variant="outline"
          >
            Retry articles
          </Button>
        </div>
      ) : articles.isPending ? (
        <output>Loading articles…</output>
      ) : (
        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="font-medium text-sm">Article</span>
            <select
              aria-label="Article"
              className={selectClass}
              onChange={(event) => {
                setDraft(
                  articles.data?.data.find(
                    (item) => item.id === event.target.value
                  )
                );
                setIsNew(false);
              }}
              value={selected?.id ?? ""}
            >
              <option value="">Choose an article</option>
              {selected && !listed && (
                <option value={selected.id}>
                  {selected.content.title} (selected)
                </option>
              )}
              {articles.data?.data.map((article) => (
                <option key={article.id} value={article.id}>
                  {article.content.title}
                </option>
              ))}
            </select>
          </label>
          {articles.data?.data.length === 0 && <p>No articles yet.</p>}
          {permissions.canCreate && (
            <Button
              className="min-h-11"
              disabled={
                !connections.data || Boolean(connections.data.unavailableReason)
              }
              onClick={() => {
                setDraft(undefined);
                setIsNew(true);
              }}
              variant="outline"
            >
              New article
            </Button>
          )}
        </div>
      )}
      {(pages.length > 0 || next) && (
        <nav aria-label="Article pages" className="flex flex-wrap gap-2">
          {pages.length > 0 && (
            <Button
              className="min-h-11"
              onClick={() => setPages((current) => current.slice(0, -1))}
              variant="outline"
            >
              Newer articles
            </Button>
          )}
          {next && (
            <Button
              className="min-h-11"
              onClick={() => setPages((current) => [...current, next])}
              variant="outline"
            >
              Older articles
            </Button>
          )}
        </nav>
      )}
      {(isNew || selected) &&
        (permissions.canCreate ? (
          <ArticleEditor
            article={selected}
            connections={connections.data?.data ?? []}
            images={images}
            key={selected ? `${selected.id}:${selected.draftVersion}` : "new"}
            onSaved={async (article) => {
              setDraft(article);
              setIsNew(false);
              setPages([]);
              await refresh();
            }}
            workspaceId={workspaceId}
          />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>{selected?.content.title}</CardTitle>
            </CardHeader>
            <CardContent>
              {selected && (
                <ArticlePreview content={selected.content} images={images} />
              )}
            </CardContent>
          </Card>
        ))}
      {selected && (
        <Card>
          <CardHeader>
            <CardTitle>Publication history</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {selected.publications.length === 0 && (
              <p>
                No publication selected. Saving a draft does not change your
                site.
              </p>
            )}
            {selected.publications.map((publication) => (
              <div
                className="space-y-2 rounded-md border p-3"
                key={publication.id}
              >
                <p>
                  Revision {publication.revisionNumber} ·{" "}
                  {publication.operation} · {publication.status}
                </p>
                <p className="text-muted-foreground text-sm">
                  {publication.options.status} ·{" "}
                  {new Date(publication.scheduledAt).toLocaleString()}
                </p>
                {wixTermFields.map(({ field, label }) => {
                  const options = publication.options;
                  if (
                    !("provider" in options) ||
                    options.provider !== "wix" ||
                    !options[field]
                  ) {
                    return null;
                  }
                  return (
                    <p className="break-words text-sm" key={field}>
                      {label} · {options[field].join(", ")}
                    </p>
                  );
                })}
                {publication.remoteUrl && (
                  <a
                    className="inline-flex min-h-11 items-center underline"
                    href={publication.remoteUrl}
                    rel="noreferrer"
                    target="_blank"
                  >
                    View remote post
                  </a>
                )}
                {publication.error && <output>{publication.error}</output>}
                {permissions.canPublish && (
                  <div className="flex flex-wrap gap-2">
                    {publication.status === "queued" && (
                      <Button
                        className="min-h-11"
                        disabled={busy}
                        onClick={() =>
                          perform(() =>
                            runEffect(
                              client.articles.cancel({
                                params: {
                                  workspaceId,
                                  id: selected.id,
                                  publicationId: publication.id,
                                },
                              })
                            )
                          )
                        }
                        variant="outline"
                      >
                        Cancel publication
                      </Button>
                    )}
                    {publication.status === "failed" && (
                      <Button
                        className="min-h-11"
                        disabled={busy}
                        onClick={() =>
                          perform(() =>
                            runEffect(
                              client.articles.retry({
                                params: {
                                  workspaceId,
                                  id: selected.id,
                                  publicationId: publication.id,
                                },
                              })
                            )
                          )
                        }
                        variant="outline"
                      >
                        Retry selected revision
                      </Button>
                    )}
                    {publication.status === "unknown" && (
                      <div className="space-y-2">
                        <p>
                          Check the site for a matching post. This operation
                          will not be sent again automatically.
                        </p>
                        <label
                          className="block space-y-1"
                          htmlFor={`${publication.id}-remote`}
                        >
                          <span className="text-sm">
                            {
                              remoteIdLabel[
                                connectionById.get(publication.connectionId)
                                  ?.provider ?? "wordpress_self_hosted"
                              ]
                            }
                          </span>
                          <Input
                            id={`${publication.id}-remote`}
                            inputMode={
                              (
                                connectionById.get(publication.connectionId)
                                  ?.provider ?? "wordpress_self_hosted"
                              ).startsWith("wordpress")
                                ? "numeric"
                                : "text"
                            }
                            onChange={(event) =>
                              setRemoteIds({
                                ...remoteIds,
                                [publication.id]: event.target.value,
                              })
                            }
                            value={remoteIds[publication.id] ?? ""}
                          />
                        </label>
                        <Button
                          className="min-h-11"
                          disabled={busy || !remoteIds[publication.id]?.trim()}
                          onClick={() =>
                            perform(() =>
                              runEffect(
                                client.articles.reconcile({
                                  params: {
                                    workspaceId,
                                    id: selected.id,
                                    publicationId: publication.id,
                                  },
                                  payload: {
                                    remoteId: (
                                      remoteIds[publication.id] ?? ""
                                    ).trim(),
                                  },
                                })
                              )
                            )
                          }
                          variant="outline"
                        >
                          Verify existing post
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      {permissions.canViewAccounts && (
        <Card>
          <CardHeader>
            <CardTitle>Publishing destinations</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {connections.error ? (
              <div role="alert">
                <p>Could not load publishing destinations.</p>
                <Button
                  className="min-h-11"
                  onClick={() => connections.refetch()}
                  variant="outline"
                >
                  Retry sites
                </Button>
              </div>
            ) : (
              connections.data?.data.map((connection) => (
                <div className="space-y-3" key={connection.id}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p>
                        {providerLabel[connection.provider]} · {connection.name}{" "}
                        · {connection.siteUrl}
                        {!connection.canPublish && " · Drafts only"}
                      </p>
                      {connection.destination && (
                        <p className="text-muted-foreground text-sm">
                          {connection.destination}
                        </p>
                      )}
                      {!connection.ready && (
                        <p className="text-sm">
                          Needs setup before articles can be sent.
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {permissions.canManageSocials &&
                        !connection.provider.startsWith("wordpress") && (
                          <Button
                            className="min-h-11"
                            disabled={busy}
                            onClick={() =>
                              setSettingUp(
                                settingUp === connection.id
                                  ? null
                                  : connection.id
                              )
                            }
                            variant="outline"
                          >
                            {connection.ready
                              ? `Change ${connection.name} destination`
                              : `Set up ${connection.name}`}
                          </Button>
                        )}
                      {permissions.canManageSocials && (
                        <Button
                          className="min-h-11"
                          disabled={busy}
                          onClick={() =>
                            perform(async () => {
                              await runEffect(
                                client.cmsConnections.disconnect({
                                  params: { workspaceId, id: connection.id },
                                })
                              );
                              await registry.invalidateResources({
                                queryKey: workspaceKeys.resource(
                                  workspaceId,
                                  "cms-connections"
                                ),
                              });
                            })
                          }
                          variant="outline"
                        >
                          Disconnect {connection.name}
                        </Button>
                      )}
                    </div>
                  </div>
                  {settingUp === connection.id && (
                    <DestinationSetup
                      connection={connection}
                      onDone={() => setSettingUp(null)}
                      workspaceId={workspaceId}
                    />
                  )}
                </div>
              ))
            )}
            {permissions.canManageSocials && connections.data && (
              <>
                <Button
                  className="min-h-11"
                  disabled={busy || !connections.data.wordpressComAvailable}
                  onClick={() =>
                    perform(async () => {
                      const result = await runEffect(
                        client.cmsConnections.beginWordPressCom({
                          params: { workspaceId },
                        })
                      );
                      redirectToCms("wordpress", workspaceId, result.url);
                    })
                  }
                  variant="outline"
                >
                  Connect WordPress.com
                </Button>
                {!connections.data.wordpressComAvailable && (
                  <p className="text-muted-foreground text-sm">
                    {connections.data.unavailableReason ??
                      "WordPress.com authorization is not configured on this installation."}
                  </p>
                )}
                {connections.data.selfHostedAvailable ? (
                  <ConnectWordPress workspaceId={workspaceId} />
                ) : (
                  <p className="text-muted-foreground text-sm">
                    Self-hosted site connections are unavailable on this server.
                  </p>
                )}
                <ConnectProviders
                  available={connections.data.providers}
                  workspaceId={workspaceId}
                />
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ArticleEditor({
  article,
  workspaceId,
  onSaved,
  connections,
  images,
}: {
  article?: ArticleView;
  workspaceId: string;
  onSaved: (article: ArticleView) => Promise<void>;
  connections: readonly CmsConnectionView[];
  images: readonly { id: string; url: string }[];
}) {
  const { client } = useApiClient();
  const prefix = useId();
  const registry = useResourceRegistry();
  const { canPublish, canManageSocials } = usePermissions();
  const [content, setContent] = useState<typeof ArticleContent.Type>(
    article?.content ?? {
      title: "",
      summary: "",
      document: {
        version: 1,
        blocks: [{ type: "paragraph", children: [{ type: "text", text: "" }] }],
      },
    }
  );
  const readyConnections = connections.filter((connection) => connection.ready);
  const [destination, setDestination] = useState(readyConnections[0]?.id ?? "");
  const destinationProvider = connections.find(
    (connection) => connection.id === destination
  )?.provider;
  const [options, setOptions] = useState<ArticlePublicationOptions>(() =>
    defaultOptions(destinationProvider)
  );
  const [operation, setOperation] = useState<"create" | "update">("create");
  const [schedule, setSchedule] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const creationKey = useRef(crypto.randomUUID());
  const publicationKey = useRef(crypto.randomUUID());
  const dirty = JSON.stringify(content) !== JSON.stringify(article?.content);
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const saved = await runEffect(
        article
          ? client.articles.save({
              params: { workspaceId, id: article.id },
              payload: { expectedVersion: article.draftVersion, content },
            })
          : client.articles.create({
              params: { workspaceId },
              payload: { content, idempotencyKey: creationKey.current },
            })
      );
      await onSaved(saved);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  };
  const publish = async () => {
    if (!article) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await runEffect(
        client.articles.publish({
          params: { workspaceId, id: article.id },
          payload: {
            expectedVersion: article.draftVersion,
            connectionId: destination,
            operation,
            options,
            ...(schedule
              ? { scheduledAt: new Date(schedule).toISOString() }
              : {}),
            idempotencyKey: publicationKey.current,
          },
        })
      );
      publicationKey.current = crypto.randomUUID();
      await registry.invalidateResources({
        queryKey: workspaceKeys.resource(workspaceId, "articles"),
      });
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {article ? `Draft revision ${article.draftVersion}` : "New article"}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {error && <p role="alert">{error}</p>}
        <form className="space-y-4" onSubmit={save}>
          <fieldset className="space-y-4" disabled={busy}>
            <label className="block space-y-1" htmlFor={`${prefix}-title`}>
              <span className="font-medium text-sm">Article title</span>
              <Input
                id={`${prefix}-title`}
                maxLength={1000}
                onChange={(event) =>
                  setContent({ ...content, title: event.target.value })
                }
                required
                value={content.title}
              />
            </label>
            <label className="block space-y-1" htmlFor={`${prefix}-summary`}>
              <span className="text-sm">Summary</span>
              <Textarea
                id={`${prefix}-summary`}
                onChange={(event) =>
                  setContent({ ...content, summary: event.target.value })
                }
                value={content.summary ?? ""}
              />
            </label>
            <DocumentEditor
              document={content.document}
              images={images}
              onChange={(document) => setContent({ ...content, document })}
            />
            <Button
              className="min-h-11"
              disabled={!(content.title.trim() && dirty)}
              type="submit"
            >
              {busy ? "Saving…" : "Save article"}
            </Button>
          </fieldset>
        </form>
        <p className="text-muted-foreground text-sm">
          Saving creates a new draft revision. Scheduled and published revisions
          stay unchanged.
        </p>
        {article && canPublish && (
          <form onSubmit={(event) => event.preventDefault()}>
            <fieldset
              className="space-y-3 rounded-md border p-4"
              disabled={busy}
            >
              <legend className="px-1 font-medium text-sm">
                Select saved revision for publishing
              </legend>
              <label className="block space-y-1">
                <span className="text-sm">Destination site</span>
                <select
                  aria-label="Destination site"
                  className={selectClass}
                  onChange={(event) => {
                    setDestination(event.target.value);
                    setOptions(
                      defaultOptions(
                        connections.find(
                          (connection) => connection.id === event.target.value
                        )?.provider
                      )
                    );
                    publicationKey.current = crypto.randomUUID();
                  }}
                  value={destination}
                >
                  <option value="">Choose a site</option>
                  {connections.map((connection) => (
                    <option
                      disabled={!connection.ready}
                      key={connection.id}
                      value={connection.id}
                    >
                      {providerLabel[connection.provider]} · {connection.name}
                      {connection.ready ? "" : " (needs setup)"}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-sm">Remote operation</span>
                <select
                  aria-label="Remote operation"
                  className={selectClass}
                  onChange={(event) => {
                    setOperation(event.target.value as typeof operation);
                    publicationKey.current = crypto.randomUUID();
                  }}
                  value={operation}
                >
                  <option value="create">Create post</option>
                  <option value="update">Update existing post</option>
                </select>
              </label>
              <PublicationOptionsFields
                images={images}
                key={JSON.stringify([
                  workspaceId,
                  destination,
                  canManageSocials,
                ])}
                onChange={(next) => {
                  setOptions(next);
                  publicationKey.current = crypto.randomUUID();
                }}
                provider={destinationProvider}
                value={options}
                wixSite={
                  canManageSocials
                    ? { workspaceId, id: destination }
                    : undefined
                }
              />
              <label className="block space-y-1" htmlFor={`${prefix}-schedule`}>
                <span className="text-sm">Schedule (optional)</span>
                <Input
                  id={`${prefix}-schedule`}
                  onChange={(event) => {
                    setSchedule(event.target.value);
                    publicationKey.current = crypto.randomUUID();
                  }}
                  type="datetime-local"
                  value={schedule}
                />
              </label>
              {dirty && <p>Save your changes before selecting a revision.</p>}
              <Button
                className="min-h-11"
                disabled={dirty || !destination}
                onClick={async (event) => {
                  if (event.currentTarget.form?.reportValidity()) {
                    await publish();
                  }
                }}
                type="button"
              >
                {schedule
                  ? "Schedule selected revision"
                  : "Send selected revision"}
              </Button>
            </fieldset>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function ConnectWordPress({ workspaceId }: { workspaceId: string }) {
  const prefix = useId();
  const { client } = useApiClient();
  const registry = useResourceRegistry();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setError(null);
    setBusy(true);
    try {
      await runEffect(
        client.cmsConnections.connectWordPress({
          params: { workspaceId },
          payload: {
            name: String(data.get("name")),
            siteUrl: String(data.get("siteUrl")),
            username: String(data.get("username")),
            applicationPassword: String(data.get("applicationPassword")),
          },
        })
      );
      form.reset();
      await registry.invalidateResources({
        queryKey: workspaceKeys.resource(workspaceId, "cms-connections"),
      });
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="space-y-3" onSubmit={submit}>
      <fieldset className="space-y-3 rounded-md border p-4" disabled={busy}>
        <legend className="px-1 text-sm">
          Connect a self-hosted WordPress site
        </legend>
        {(
          [
            ["name", "Site name", "text"],
            ["siteUrl", "Site URL", "url"],
            ["username", "WordPress username", "text"],
            ["applicationPassword", "Application password", "password"],
          ] as const
        ).map(([name, label, type]) => (
          <label
            className="block space-y-1"
            htmlFor={`${prefix}-${name}`}
            key={name}
          >
            <span className="text-sm">{label}</span>
            <Input
              autoComplete={type === "password" ? "new-password" : "off"}
              id={`${prefix}-${name}`}
              name={name}
              required
              type={type}
            />
          </label>
        ))}
        <p className="text-muted-foreground text-sm">
          Create an Application Password in your WordPress user profile. Use
          your public HTTPS site URL.
        </p>
        <Button className="min-h-11" type="submit">
          {busy ? "Connecting…" : "Connect self-hosted site"}
        </Button>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
