export interface Env {
  readonly DB: D1Database;
  readonly DELULU_API_URL: string;
  readonly DELULU_APP_URL: string;
  /** The Clerk instance Delulu signs people in with. */
  readonly CLERK_ISSUER: string;
  /** Workspace IDs that may use Pipeline, separated by commas, or * for all. */
  readonly PIPELINE_WORKSPACES?: string;
}

/** Nobody gets in until a workspace is listed. */
export const isOpenTo = (env: Env, workspaceId: string) => {
  const allowed = (env.PIPELINE_WORKSPACES ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return (
    workspaceId !== "" &&
    (allowed.includes("*") || allowed.includes(workspaceId))
  );
};
