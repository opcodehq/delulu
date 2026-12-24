import { Button } from "@delulu/design-system/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@delulu/design-system/components/ui/dialog";
import { Input } from "@delulu/design-system/components/ui/input";
import { cn } from "@delulu/design-system/lib/utils";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useState } from "react";
import { toast } from "sonner";
import type { AgentToken } from "../../shared/content.ts";
import { Frame, Panel, ReadingPage } from "../components/page.tsx";
import { CopyButton } from "../editor/writing-area.tsx";
import { api, errorMessage } from "../lib/api.ts";
import { queryClient, tokensQuery } from "../lib/queries.ts";
import { useSession } from "../lib/session.tsx";
import { fullTime, shortAge } from "../lib/time.ts";

/** Rows that close a section, edge to edge under one line. */
const rowsStyle = "-mx-3 -mb-3 border-t";

const Section = ({
  title,
  description,
  footer,
  children,
}: {
  title: string;
  description: string;
  footer?: ReactNode;
  children: ReactNode;
}) => (
  <Frame footer={footer}>
    <div className="space-y-3 p-3">
      <div className="space-y-1">
        <h2 className="font-medium text-sm">{title}</h2>
        <p className="max-w-prose text-pretty text-[0.8125rem] text-muted-foreground">
          {description}
        </p>
      </div>
      {children}
    </div>
  </Frame>
);

const Confirm = ({
  open,
  title,
  description,
  action,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: string;
  action: string;
  onConfirm: () => void;
  onClose: () => void;
}) => (
  <Dialog onOpenChange={(next) => !next && onClose()} open={open}>
    <DialogContent>
      <Panel className="p-4">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
      </Panel>
      <DialogFooter className="px-2 pt-2 pb-1">
        <Button onClick={onClose} variant="outline">
          Cancel
        </Button>
        <Button
          onClick={() => {
            onConfirm();
            onClose();
          }}
          variant="destructive"
        >
          {action}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
);

const Snippet = ({ label, text }: { label: string; text: string }) => (
  <div className="rounded-lg bg-muted">
    <div className="flex items-center justify-between pt-1 pr-1 pl-3 text-muted-foreground text-sm">
      {label}
      <CopyButton label={`Copy ${label.toLowerCase()}`} text={text} />
    </div>
    <pre className="overflow-x-auto p-3 pt-1 font-mono text-[0.8125rem] leading-relaxed">
      {text}
    </pre>
  </div>
);

const mcpConfig = (token: string) =>
  JSON.stringify(
    {
      mcpServers: {
        pipeline: {
          type: "http",
          url: `${window.location.origin}/mcp`,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2
  );

const Agents = () => {
  const tokens = useQuery(tokensQuery);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<
    (AgentToken & { token: string }) | null
  >(null);
  const [revoking, setRevoking] = useState<AgentToken | null>(null);
  const changed = () =>
    queryClient.invalidateQueries({ queryKey: tokensQuery.queryKey });
  const onError = (error: unknown) => toast.error(errorMessage(error));
  const create = useMutation({
    mutationFn: () =>
      api.post<AgentToken & { token: string }>("/tokens", { name }),
    onSuccess: (token) => {
      setCreated(token);
      setName("");
      changed();
    },
    onError,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/tokens/${id}`),
    onSuccess: (_result, id) => {
      setCreated((current) => (current?.id === id ? null : current));
      changed();
    },
    onError,
  });

  return (
    <Section
      description="Give each bot its own token. It can read and update this workspace over MCP, and its name shows on everything it does."
      footer="Agents cannot post, delete or change settings."
      title="Agents"
    >
      <form
        className="flex max-w-md gap-2"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          create.mutate();
        }}
      >
        <Input
          aria-label="Agent name"
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
          placeholder="Agent name"
          value={name}
        />
        <Button disabled={!name.trim() || create.isPending} type="submit">
          Create token
        </Button>
      </form>
      {created && (
        <div className="space-y-3">
          <output className="block text-sm">
            Copy this now. The token for {created.name} is not shown again.
          </output>
          <Snippet label="Token" text={created.token} />
          <Snippet label="MCP config" text={mcpConfig(created.token)} />
        </div>
      )}
      {tokens.isError && (
        <p className="text-muted-foreground text-sm">
          Tokens did not load: {errorMessage(tokens.error)}
        </p>
      )}
      {Boolean(tokens.data?.length) && (
        <ul className={cn(rowsStyle, "divide-y")}>
          {tokens.data?.map((token) => (
            <li
              className="flex items-center gap-3 py-1 pr-1 pl-3"
              key={token.id}
            >
              <span className="min-w-0 flex-1 truncate font-medium text-sm">
                {token.name}
              </span>
              <span
                className="text-muted-foreground text-sm"
                title={`Created ${fullTime(token.createdAt)}`}
              >
                {token.lastUsedAt
                  ? `Last used ${shortAge(token.lastUsedAt)}`
                  : "Never used"}
              </span>
              <Button onClick={() => setRevoking(token)} variant="ghost">
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Confirm
        action="Revoke"
        description="It loses access right away. Everything it added stays."
        onClose={() => setRevoking(null)}
        onConfirm={() => revoking && revoke.mutate(revoking.id)}
        open={revoking !== null}
        title={`Revoke ${revoking?.name ?? "token"}?`}
      />
    </Section>
  );
};

export const SettingsPage = () => {
  const { workspace } = useSession();
  return (
    <ReadingPage title="Settings">
      {workspace.managesAgents ? (
        <Agents />
      ) : (
        <Section
          description="Bots and assistants that keep this workspace up to date over MCP."
          title="Agents"
        >
          <p className="text-sm">
            Only owners and admins can add or remove agents.
          </p>
        </Section>
      )}
    </ReadingPage>
  );
};
