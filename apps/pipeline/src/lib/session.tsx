import { createContext, type ReactNode, useContext, useState } from "react";
import type { Actor } from "../../shared/content.ts";
import type { Session, SessionWorkspace } from "../../shared/session.ts";
import { sendAsWorkspace } from "./api.ts";

const STORAGE_KEY = "pipeline:workspace";
const LINK_PARAM = "workspace";

interface ActiveSession extends Session {
  readonly workspace: SessionWorkspace;
}
const SessionContext = createContext<ActiveSession | null>(null);

/** A link that names its workspace wins over the one used last. */
const chooseWorkspace = (workspaces: readonly SessionWorkspace[]) => {
  const url = new URL(window.location.href);
  const linked = url.searchParams.get(LINK_PARAM);
  if (linked) {
    url.searchParams.delete(LINK_PARAM);
    window.history.replaceState(null, "", url);
  }
  const saved = localStorage.getItem(STORAGE_KEY);
  const open = workspaces.filter((item) => item.open);
  const chosen =
    open.find((item) => item.id === linked) ??
    open.find((item) => item.id === saved) ??
    open[0];
  if (chosen) {
    localStorage.setItem(STORAGE_KEY, chosen.id);
    sendAsWorkspace(chosen.id);
  }
  return chosen;
};

/** A tab keeps its workspace, whatever another tab switches to. */
export const SessionProvider = ({
  session,
  closed,
  children,
}: {
  session: Session;
  closed: ReactNode;
  children: ReactNode;
}) => {
  const [workspace] = useState(() => chooseWorkspace(session.workspaces));
  return workspace ? (
    <SessionContext value={{ ...session, workspace }}>
      {children}
    </SessionContext>
  ) : (
    closed
  );
};

export const useSession = () => {
  const session = useContext(SessionContext);
  if (!session) {
    throw new Error("useSession needs SessionProvider");
  }
  return session;
};

/** Reloads, so nothing from one workspace can linger in another. */
export const switchWorkspace = (id: string) => {
  localStorage.setItem(STORAGE_KEY, id);
  window.location.assign("/");
};

export const useActorName = () => {
  const { user } = useSession();
  return (actor: Actor) => (actor.userId === user.id ? "You" : actor.name);
};
