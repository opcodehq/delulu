import { Button } from "@delulu/design-system/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@delulu/design-system/components/ui/sheet";
import { Icon } from "@delulu/design-system/providers/icon";
import { Add01Icon, Menu01Icon, Search01Icon } from "@delulu/icons";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, Route, Switch, useLocation } from "wouter";
import { ContentDetail } from "./components/content-detail.tsx";
import { NewContent } from "./components/new-content.tsx";
import { SearchPalette } from "./components/search-palette.tsx";
import { Sidebar } from "./components/sidebar.tsx";
import { EmptyState, LoadError } from "./components/states.tsx";
import { signRequests } from "./lib/api.ts";
import { useAuth } from "./lib/clerk.ts";
import { sessionQuery, syncQuery } from "./lib/queries.ts";
import { SessionProvider } from "./lib/session.tsx";
import { abandonDrafts } from "./lib/use-autosaved.ts";
import { useCovered, usePeek } from "./lib/use-filters.ts";
import { ActivityPage } from "./pages/activity.tsx";
import { BoardPage } from "./pages/board.tsx";
import { DocPage } from "./pages/doc.tsx";
import { LibraryPage } from "./pages/library.tsx";
import { NotOpenPage } from "./pages/not-open.tsx";
import { SettingsPage } from "./pages/settings.tsx";
import { SignInPage } from "./pages/sign-in.tsx";

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.matches("input, textarea, select"));

const Shell = () => {
  const [path, navigate] = useLocation();
  const [creating, setCreating] = useState(false);
  const [searching, setSearching] = useState(false);
  const [menu, setMenu] = useState(false);
  useQuery(syncQuery);
  const covered = useCovered(usePeek().peek !== null);

  useEffect(() => setMenu(false), [path]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        setSearching((open) => !open);
        return;
      }
      if (
        event.key === "c" &&
        !(event.metaKey || event.ctrlKey || event.altKey) &&
        !isTyping(event.target) &&
        !document.querySelector("[role=dialog], [role=menu]")
      ) {
        event.preventDefault();
        setCreating(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const sidebar = (
    <Sidebar
      onNew={() => {
        setMenu(false);
        setCreating(true);
      }}
      onSearch={() => {
        setMenu(false);
        setSearching(true);
      }}
    />
  );
  return (
    <div className="flex h-full max-md:flex-col">
      <div className="w-52 shrink-0 border-r max-md:hidden" inert={covered}>
        {sidebar}
      </div>
      <div
        className="flex shrink-0 items-center gap-1 border-b bg-canvas px-2 py-1 md:hidden"
        inert={covered}
      >
        <Button
          aria-label="Menu"
          onClick={() => setMenu(true)}
          size="icon"
          variant="ghost"
        >
          <Icon icon={Menu01Icon} size={18} />
        </Button>
        <span className="flex-1 font-semibold">Pipeline</span>
        <Button
          aria-label="Search"
          onClick={() => setSearching(true)}
          size="icon"
          variant="ghost"
        >
          <Icon icon={Search01Icon} size={18} />
        </Button>
        <Button aria-label="New" onClick={() => setCreating(true)} size="icon">
          <Icon icon={Add01Icon} size={18} />
        </Button>
      </div>
      <Sheet onOpenChange={setMenu} open={menu}>
        <SheetContent className="w-72 p-0" side="left">
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SheetDescription className="sr-only">
            Pages, docs and settings
          </SheetDescription>
          {sidebar}
        </SheetContent>
      </Sheet>
      <main className="min-h-0 min-w-0 flex-1 bg-background">
        <Switch>
          <Route path="/">
            <BoardPage />
          </Route>
          <Route path="/content">
            <LibraryPage />
          </Route>
          <Route path="/content/:id">
            {({ id }) => <ContentDetail id={id} key={id} />}
          </Route>
          <Route path="/docs/:id">
            {({ id }) => <DocPage id={id} key={id} />}
          </Route>
          <Route path="/activity">
            <ActivityPage />
          </Route>
          <Route path="/settings">
            <SettingsPage />
          </Route>
          <Route>
            <EmptyState
              action={
                <Button asChild variant="outline">
                  <Link href="/">Go to the board</Link>
                </Button>
              }
              title="This page does not exist"
            />
          </Route>
        </Switch>
      </main>
      <NewContent
        onCreated={({ id }) =>
          navigate(
            path === "/" || path === "/content"
              ? `${path}?open=${id}`
              : `/content/${id}`
          )
        }
        onOpenChange={setCreating}
        open={creating}
      />
      <SearchPalette onOpenChange={setSearching} open={searching} />
    </div>
  );
};

const SignedIn = ({ userId }: { userId: string }) => {
  const session = useQuery(sessionQuery(userId));
  if (session.isPending) {
    return null;
  }
  if (session.isError) {
    return <LoadError error={session.error} retry={() => session.refetch()} />;
  }
  return (
    <SessionProvider
      closed={<NotOpenPage session={session.data} />}
      session={session.data}
    >
      <Shell />
    </SessionProvider>
  );
};

/** Someone else signed in. A new page is sure to hold nothing of the last one's. */
const Restart = () => {
  useEffect(() => {
    abandonDrafts();
    window.location.reload();
  }, []);
  return null;
};

export const App = () => {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  if (!isLoaded) {
    return null;
  }
  if (!(isSignedIn && userId)) {
    return <SignInPage />;
  }
  return signRequests(userId, getToken) ? (
    <SignedIn userId={userId} />
  ) : (
    <Restart />
  );
};
