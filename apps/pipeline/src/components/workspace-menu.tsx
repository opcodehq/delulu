import { LogoIcon } from "@delulu/design-system/components/logo";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@delulu/design-system/components/ui/dropdown-menu";
import { Icon } from "@delulu/design-system/providers/icon";
import { ArrowDown01Icon } from "@delulu/icons";
import { useClerk } from "../lib/clerk.ts";
import { deluluUrl } from "../lib/config.ts";
import { switchWorkspace, useSession } from "../lib/session.tsx";

export const WorkspaceMenu = () => {
  const { user, workspace, workspaces } = useSession();
  const { signOut } = useClerk();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Workspace: ${workspace.name}`}
        className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-accent max-md:h-11"
      >
        <LogoIcon className="size-[1.125rem] shrink-0 text-primary" />
        <span className="truncate font-semibold text-sm">{workspace.name}</span>
        <Icon
          className="shrink-0 text-muted-foreground"
          icon={ArrowDown01Icon}
          size={14}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="z-[70] w-60">
        <DropdownMenuLabel className="truncate font-normal text-muted-foreground text-xs">
          {user.email ?? user.name}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          onValueChange={switchWorkspace}
          value={workspace.id}
        >
          {workspaces
            .filter((item) => item.open)
            .map((item) => (
              <DropdownMenuRadioItem key={item.id} value={item.id}>
                <span className="truncate">{item.name}</span>
              </DropdownMenuRadioItem>
            ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <a href={deluluUrl} rel="noreferrer" target="_blank">
            Open Delulu
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => signOut({ redirectUrl: "/" })}>
          Sign out of Delulu
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
