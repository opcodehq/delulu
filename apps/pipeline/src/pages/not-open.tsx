import { LogoIcon } from "@delulu/design-system/components/logo";
import { Button } from "@delulu/design-system/components/ui/button";
import type { Session } from "../../shared/session.ts";
import { Panel } from "../components/page.tsx";
import { CopyButton } from "../editor/writing-area.tsx";
import { useClerk } from "../lib/clerk.ts";

/** Signed in, but Pipeline is not enabled for any of their workspaces. */
export const NotOpenPage = ({ session }: { session: Session }) => {
  const { signOut } = useClerk();
  const { user, workspaces } = session;
  return (
    <main className="h-full overflow-y-auto bg-canvas">
      <div className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-6 px-4 py-12">
        <header className="space-y-2">
          <LogoIcon className="mb-4 size-8 text-primary" />
          <h1 className="text-balance font-semibold text-xl tracking-tight">
            Pipeline is not open to you yet
          </h1>
          <p className="text-pretty text-muted-foreground text-sm leading-relaxed">
            {workspaces.length > 0
              ? "Send a workspace ID below to whoever runs Pipeline so they can turn it on. You also need to be able to edit posts in that workspace."
              : "This account is not in a Delulu workspace. Ask for an invite, or use the account you work with."}
          </p>
        </header>
        {workspaces.length > 0 && (
          <Panel>
            <ul className="divide-y">
              {workspaces.map(({ id, name }) => (
                <li
                  className="flex items-center gap-3 py-2.5 pr-2 pl-4"
                  key={id}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-sm">{name}</p>
                    <p className="truncate font-mono text-muted-foreground text-xs">
                      {id}
                    </p>
                  </div>
                  <CopyButton label={`Copy ID for ${name}`} text={id}>
                    Copy ID
                  </CopyButton>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        <footer className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="min-w-0 break-words text-muted-foreground text-sm">
            Signed in as{" "}
            <span className="text-foreground">{user.email ?? user.name}</span>
          </p>
          <Button
            onClick={() => signOut({ redirectUrl: "/" })}
            variant="outline"
          >
            Use another account
          </Button>
        </footer>
      </div>
    </main>
  );
};
