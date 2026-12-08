import { Effect, Schema } from "effect";
import { Model } from "effect/schema";
import { MemberId, UserId, WorkspaceId } from "../kernel/ids";
import { domainErrorFields, entityFields, repository } from "./shared";

export const WorkspaceRole = Schema.Literals([
  "owner",
  "admin",
  "editor",
  "viewer",
  "approver",
]);
export type WorkspaceRole = typeof WorkspaceRole.Type;
export class WorkspaceMember extends Model.Class<WorkspaceMember>(
  "WorkspaceMember"
)({
  ...entityFields(MemberId),
  workspaceId: WorkspaceId,
  userId: UserId,
  role: WorkspaceRole,
}) {}
export class WorkspaceMemberError extends Schema.TaggedError<WorkspaceMemberError>()(
  "WorkspaceMemberError",
  domainErrorFields
) {}
export const makeWorkspaceMemberRepository = Effect.fn(
  "makeWorkspaceMemberRepository"
)(() =>
  repository(
    WorkspaceMember,
    "id",
    "workspace_members",
    "WorkspaceMemberRepository"
  )
);
