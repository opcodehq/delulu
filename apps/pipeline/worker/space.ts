/**
 * One workspace's data. Every query takes this instead of the bare database, so
 * none of them can forget which workspace it is for.
 */
export interface Space {
  readonly db: D1Database;
  readonly workspaceId: string;
}
