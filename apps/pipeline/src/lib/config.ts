const env = import.meta.env;

/** Public by design. It only names Delulu's production Clerk instance. */
export const clerkKey: string =
  env.VITE_CLERK_PUBLISHABLE_KEY || `pk_live_${btoa("clerk.delulu.social$")}`;
export const deluluUrl: string =
  env.VITE_DELULU_APP_URL || "https://solulu.delulu.social";
