import { LogoIcon } from "@delulu/design-system/components/logo";
import { Button } from "@delulu/design-system/components/ui/button";
import type { Session } from "../../shared/session.ts";
import { Frame, Rails } from "../components/page.tsx";
import { CopyButton } from "../editor/writing-area.tsx";
import { useClerk } from "../lib/clerk.ts";

/** Signed in, but Pipeline is not enabled for any of their workspaces. */
export const NotOpenPage = ({ session }: { session: Session }) => {
  const { signOut } = useClerk();
  return (
    <main className="h-full overflow-y-auto bg-background">
      <Rails className="flex max-w-sm flex-col justify-center pb-5">
        <Frame
          footer={`Signed in as ${session.user.email ?? session.user.name}`}
          header={
            <>
              <LogoIcon className="size-4 text-primary" />
              <h1 className="font-semibold">Pipeline is not open to you yet</h1>
            </>
          }
        >
          <div className="space-y-3 p-3 text-[0.8125rem]">
            <p className="text-muted-foreground">
              It needs to be enabled for your workspace, and you need to be able
              to edit posts there.
            </p>
            {session.workspaces.length > 0 && (
              <ul className="-mx-3 divide-y border-y">
                {session.workspaces.map((workspace) => (
                  <li
                    className="flex items-center gap-2 py-1 pr-1 pl-3"
                    key={workspace.id}
                  >
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {workspace.name}
                    </span>
                    <CopyButton label="Copy workspace ID" text={workspace.id} />
                  </li>
                ))}
              </ul>
            )}
            <Button
              onClick={() => signOut({ redirectUrl: "/" })}
              variant="outline"
            >
              Use another account
            </Button>
          </div>
        </Frame>
      </Rails>
    </main>
  );
};
