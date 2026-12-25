import type { Activity, ActivityPage, Actor } from "../shared/content.ts";
import type { Space } from "./space.ts";

type SubjectType = Activity["subjectType"];
interface Entry {
  /** The `change_id` that the described change saves on its record. */
  readonly changeId: string;
  readonly at: number;
  readonly actor: Actor;
  readonly action: Activity["action"];
  readonly subjectType: SubjectType;
  readonly subjectId: string;
  readonly detail?: string;
}

const tables = { content: "content", doc: "docs" } as const;
const EDIT_SESSION = 30 * 60 * 1000;

/**
 * Statements to run in the same batch as the change they describe. They only
 * take effect if that change landed, which its `change_id` proves.
 */
export const recordActivity = (
  { db, workspaceId }: Space,
  entry: Entry
): D1PreparedStatement[] => {
  const landed = `EXISTS (SELECT 1 FROM ${tables[entry.subjectType]} WHERE id = ?5 AND change_id = ?9)`;
  const values = [
    entry.at,
    entry.actor.name,
    entry.action,
    entry.subjectType,
    entry.subjectId,
    entry.detail ?? "",
    entry.actor.userId,
    workspaceId,
    entry.changeId,
  ];
  const insert = `INSERT INTO activity (at, actor, action, subject_type, subject_id, detail, actor_user_id, workspace_id)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE ${landed}`;
  if (entry.action !== "edited") {
    return [db.prepare(insert).bind(...values)];
  }
  // Autosave writes every second or so. One sitting is one line in the feed.
  return [
    db
      .prepare(
        `DELETE FROM activity WHERE subject_id = ?2 AND actor = ?3 AND actor_user_id IS ?5 AND action = 'edited' AND at > ?4
         AND EXISTS (SELECT 1 FROM ${tables[entry.subjectType]} WHERE id = ?2 AND change_id = ?1)`
      )
      .bind(
        entry.changeId,
        entry.subjectId,
        entry.actor.name,
        entry.at - EDIT_SESSION,
        entry.actor.userId
      ),
    db.prepare(insert).bind(...values),
  ];
};

interface ActivityRow {
  id: number;
  at: number;
  actor: string;
  actor_user_id: string | null;
  action: Activity["action"];
  subject_type: SubjectType;
  subject_id: string;
  subject_title: string | null;
  detail: string;
}

export const listActivity = async (
  { db, workspaceId }: Space,
  input: { cursor?: number; subjectId?: string; limit?: number }
): Promise<ActivityPage> => {
  const limit = input.limit ?? 50;
  const { results } = await db
    .prepare(
      `SELECT a.*, coalesce(c.title, d.title) AS subject_title FROM activity a
       LEFT JOIN content c ON a.subject_type = 'content' AND c.id = a.subject_id
       LEFT JOIN docs d ON a.subject_type = 'doc' AND d.id = a.subject_id
       WHERE a.workspace_id = ?4 AND (?1 IS NULL OR a.id < ?1) AND (?2 IS NULL OR a.subject_id = ?2)
       ORDER BY a.id DESC LIMIT ?3`
    )
    .bind(input.cursor ?? null, input.subjectId ?? null, limit + 1, workspaceId)
    .all<ActivityRow>();
  const rows = results.slice(0, limit);
  return {
    data: rows.map((row) => ({
      id: row.id,
      at: row.at,
      actor: { name: row.actor, userId: row.actor_user_id },
      action: row.action,
      subjectType: row.subject_type,
      subjectId: row.subject_id,
      subjectTitle: row.subject_title ?? "Untitled",
      detail: row.detail,
    })),
    nextCursor: results.length > limit ? (rows.at(-1)?.id ?? null) : null,
  };
};
