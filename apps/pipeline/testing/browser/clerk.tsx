import { type ReactNode, useSyncExternalStore } from "react";
import { type Person, sessionToken } from "../../test/fake-session.ts";

// Stands in for Clerk, which owns the real form and session. Only the Vite
// config beside this file points at it, so a production build cannot.
const KEY = "fixture:person";
const SIGNED_OUT = "nobody";
const readPerson = () => localStorage.getItem(KEY) ?? "maya";

const listeners = new Set<() => void>();
const become = (person: string) => {
  localStorage.setItem(KEY, person);
  for (const listener of listeners) {
    listener();
  }
};
// Another tab, or Clerk's account switcher, can change who is signed in.
Object.assign(window, { fixtureBecome: become });
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

let current: { person: string; token: string } | null = null;
const getToken = async () => {
  const person = readPerson();
  if (person === SIGNED_OUT) {
    return null;
  }
  if (current?.person !== person) {
    current = { person, token: sessionToken(person as Person) };
  }
  return current.token;
};

export const useAuth = () => {
  const person = useSyncExternalStore(subscribe, readPerson);
  const isSignedIn = person !== SIGNED_OUT;
  return {
    isLoaded: true,
    isSignedIn,
    userId: isSignedIn ? person : null,
    getToken,
  };
};
export const useClerk = () => ({
  signOut: async ({ redirectUrl }: { redirectUrl: string }) => {
    become(SIGNED_OUT);
    window.location.assign(redirectUrl);
  },
});
export const ClerkProvider = ({ children }: { children: ReactNode }) =>
  children;
export const SignIn = () => (
  <button className="min-h-11" onClick={() => become("maya")} type="button">
    Sign in as Maya
  </button>
);
