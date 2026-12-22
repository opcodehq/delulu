"use client";

import { useUser } from "@delulu/auth";

// Comma-separated admin allowlist, configured via env (keep in sync with the
// server-side ADMIN_EMAILS configuration).
const ADMIN_EMAILS = (process.env.NEXT_PUBLIC_ADMIN_EMAILS ?? "")
  .split(",")
  .map((email) => email.trim().toLowerCase())
  .filter(Boolean);

type FeatureFlag = keyof typeof FLAG_CONFIG;

const FLAG_CONFIG = {
  affiliates: { adminOnly: true },
  snapchat: { adminOnly: true },
  twitter: { adminOnly: false },
  // The server also gates channel messages (DELULU_CHANNEL_MESSAGES_ENABLED).
  channelMessages: { adminOnly: true },
  analytics: { adminOnly: true },
  // Admin-only until the production API project is approved for Business
  // Profile access (unapproved projects have a 0 QPM quota).
  googleBusiness: { adminOnly: true },
};

const ENABLE_ALL_FEATURES =
  process.env.NEXT_PUBLIC_ENABLE_ALL_FEATURES === "true";

export function useFeatureFlag(flag: FeatureFlag): boolean {
  const { user } = useUser();
  const config: { adminOnly: boolean } = FLAG_CONFIG[flag];

  if (!config) {
    return false;
  }

  if (ENABLE_ALL_FEATURES) {
    return true;
  }

  if (config.adminOnly) {
    const email = user?.primaryEmailAddress?.emailAddress;
    return !!email && ADMIN_EMAILS.includes(email.toLowerCase());
  }

  return true;
}

export function useIsAdmin(): boolean {
  const { user } = useUser();
  const email = user?.primaryEmailAddress?.emailAddress;
  return !!email && ADMIN_EMAILS.includes(email.toLowerCase());
}
