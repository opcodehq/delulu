export interface SessionWorkspace {
  readonly id: string;
  readonly name: string;
  /** False while Pipeline is not enabled for it, or the role cannot edit. */
  readonly open: boolean;
  readonly managesAgents: boolean;
}

export interface Session {
  readonly user: {
    readonly id: string;
    readonly name: string;
    readonly email: string | null;
  };
  readonly workspaces: readonly SessionWorkspace[];
}

/** Says which of a person's workspaces a request is for. */
export const WORKSPACE_HEADER = "x-workspace-id";
