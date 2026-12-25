import type {
  Actor,
  Doc,
  DocCreate,
  DocSummary,
  DocUpdate,
} from "../shared/content.ts";
import { recordActivity } from "./activity.ts";
import { notFound, versionConflict } from "./errors.ts";
import { searchWords } from "./search.ts";
import type { Space } from "./space.ts";

interface SummaryRow {
  id: string;
  title: string;
  created_by: string;
  created_by_user_id: string | null;
  created_at: number;
  updated_at: number;
}
interface DocRow extends SummaryRow {
  body: string;
  version: number;
  archived_at: number | null;
}

const toSummary = (row: SummaryRow): DocSummary => ({
  id: row.id,
  title: row.title,
  createdBy: { name: row.created_by, userId: row.created_by_user_id },
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
const toDoc = (row: DocRow): Doc => ({
  ...toSummary(row),
  body: row.body,
  version: row.version,
  archivedAt: row.archived_at,
});

export const listDocs = async ({ db, workspaceId }: Space, search?: string) => {
  const words = searchWords(search);
  const text = "lower(title || char(10) || body)";
  const { results } = await db
    .prepare(
      `SELECT id, title, created_by, created_by_user_id, created_at, updated_at FROM docs
       WHERE workspace_id = ? AND archived_at IS NULL
       ${words.map(() => `AND (instr(${text}, ?) > 0 OR instr(${text}, ?) > 0)`).join(" ")}
       ORDER BY created_at, id`
    )
    .bind(workspaceId, ...words.flat())
    .all<SummaryRow>();
  return results.map(toSummary);
};

export const getDoc = async ({ db, workspaceId }: Space, id: string) => {
  const row = await db
    .prepare("SELECT * FROM docs WHERE id = ? AND workspace_id = ?")
    .bind(id, workspaceId)
    .first<DocRow>();
  if (!row) {
    throw notFound("That doc");
  }
  return toDoc(row);
};

export const createDoc = async (
  space: Space,
  actor: Actor,
  input: DocCreate
) => {
  const { db, workspaceId } = space;
  const id = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db
      .prepare(
        `INSERT INTO docs (id, title, body, created_by, created_at, updated_at, created_by_user_id, workspace_id, change_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?1)`
      )
      .bind(
        id,
        input.title,
        input.body ?? "",
        actor.name,
        now,
        actor.userId,
        workspaceId
      ),
    ...recordActivity(space, {
      changeId: id,
      at: now,
      actor,
      action: "created",
      subjectType: "doc",
      subjectId: id,
    }),
  ]);
  return getDoc(space, id);
};

export const updateDoc = async (
  space: Space,
  actor: Actor,
  id: string,
  input: DocUpdate
) => {
  const { db } = space;
  const current = await getDoc(space, id);
  const now = Math.max(Date.now(), current.updatedAt + 1);
  const title = input.title ?? current.title;
  const body = input.body ?? current.body;
  const edited = title !== current.title || body !== current.body;
  const archiving =
    input.archived !== undefined &&
    input.archived !== (current.archivedAt !== null);
  if (edited && input.expectedVersion !== current.version) {
    throw versionConflict("doc");
  }
  if (!(edited || archiving)) {
    return current;
  }
  const changeId = crypto.randomUUID();
  const entry = {
    changeId,
    at: now,
    actor,
    subjectType: "doc",
    subjectId: id,
  } as const;
  // Only what this request changes, so an edit never undoes someone's archive.
  const set = ["updated_at = ?", "change_id = ?"];
  const values: (string | number | null)[] = [now, changeId];
  if (edited) {
    set.push("title = ?", "body = ?", "version = version + 1");
    values.push(title, body);
  }
  if (archiving) {
    set.push("archived_at = ?");
    values.push(input.archived ? now : null);
  }
  const [updated] = await db.batch<DocRow>([
    db
      .prepare(
        `UPDATE docs SET ${set.join(", ")} WHERE id = ?
         ${edited ? "AND version = ?" : ""} RETURNING *`
      )
      .bind(...values, id, ...(edited ? [current.version] : [])),
    ...(edited ? recordActivity(space, { ...entry, action: "edited" }) : []),
    ...(archiving
      ? recordActivity(space, {
          ...entry,
          action: input.archived ? "archived" : "restored",
        })
      : []),
  ]);
  const row = updated?.results[0];
  if (!row) {
    throw versionConflict("doc");
  }
  return toDoc(row);
};
