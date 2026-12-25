import {
  type Actor,
  type Board,
  type BoardQuery,
  type Content,
  type ContentCreate,
  type ContentLink,
  type ContentListQuery,
  type ContentPage,
  type ContentSummary,
  type ContentUpdate,
  type Format,
  type Platform,
  type Stage,
  stageLabels,
  stages,
  type WritingField,
  writingFields,
} from "../shared/content.ts";
import { recordActivity } from "./activity.ts";
import { notFound, PipelineError, versionConflict } from "./errors.ts";
import { searchWords } from "./search.ts";
import type { Space } from "./space.ts";

const BOARD_COLUMN_SIZE = 40;

interface SummaryRow {
  id: string;
  title: string;
  stage: Stage;
  format: Format;
  platforms: string;
  tags: string;
  positioning: string;
  has_script: number;
  has_caption: number;
  created_by: string;
  created_by_user_id: string | null;
  created_at: number;
  updated_at: number;
  stage_changed_at: number;
  archived_at: number | null;
}
interface ContentRow extends SummaryRow {
  links: string;
  script: string;
  caption: string;
  version: number;
  external_key: string | null;
}

const summaryColumns = `id, title, stage, format, platforms, tags, positioning,
  script <> '' AS has_script, caption <> '' AS has_caption,
  created_by, created_by_user_id, created_at, updated_at, stage_changed_at, archived_at`;
const contentColumns = `${summaryColumns}, links, script, caption, version, external_key`;

const toSummary = (row: SummaryRow): ContentSummary => ({
  id: row.id,
  title: row.title,
  stage: row.stage,
  format: row.format,
  platforms: JSON.parse(row.platforms) as Platform[],
  tags: JSON.parse(row.tags) as string[],
  positioning: row.positioning,
  hasScript: Boolean(row.has_script),
  hasCaption: Boolean(row.has_caption),
  createdBy: { name: row.created_by, userId: row.created_by_user_id },
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  stageChangedAt: row.stage_changed_at,
  archivedAt: row.archived_at,
});
const toContent = (row: ContentRow): Content => ({
  ...toSummary(row),
  links: JSON.parse(row.links) as ContentLink[],
  script: row.script,
  caption: row.caption,
  version: row.version,
  externalKey: row.external_key,
});

/** Builds a WHERE clause from fixed SQL fragments and bound values. */
const filters = (
  workspaceId: string,
  query: {
    stage?: Stage;
    format?: Format;
    platform?: Platform;
    tag?: string;
    search?: string;
    createdSince?: number;
    archived?: boolean;
  }
) => {
  const where = [
    "workspace_id = ?",
    `archived_at IS ${query.archived ? "NOT " : ""}NULL`,
  ];
  const values: (string | number)[] = [workspaceId];
  const add = (sql: string, ...bound: (string | number)[]) => {
    where.push(sql);
    values.push(...bound);
  };
  if (query.stage) {
    add("stage = ?", query.stage);
  }
  if (query.format) {
    add("format = ?", query.format);
  }
  if (query.platform) {
    add(
      "EXISTS (SELECT 1 FROM json_each(platforms) WHERE value = ?)",
      query.platform
    );
  }
  if (query.tag) {
    add("EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)", query.tag);
  }
  if (query.createdSince !== undefined) {
    add("created_at >= ?", query.createdSince);
  }
  for (const word of searchWords(query.search)) {
    const text =
      "lower(title || char(10) || positioning || char(10) || tags || char(10) || caption || char(10) || script)";
    add(`(instr(${text}, ?) > 0 OR instr(${text}, ?) > 0)`, ...word);
  }
  return { where: where.join(" AND "), values };
};

export const readBoard = async (
  { db, workspaceId }: Space,
  query: BoardQuery
): Promise<Board> => {
  const { where, values } = filters(workspaceId, query);
  const [counts, created, ...columns] = await db.batch([
    db
      .prepare(
        `SELECT stage, count(*) AS total FROM content WHERE ${where} GROUP BY stage`
      )
      .bind(...values),
    // Archived work was still made today, so this counts everything.
    db
      .prepare(
        `SELECT coalesce(sum(created_at >= ?), 0) AS today, count(*) AS week
         FROM content WHERE workspace_id = ? AND created_at >= ?`
      )
      .bind(query.today, workspaceId, query.week),
    ...stages.map((stage) =>
      db
        .prepare(
          `SELECT ${summaryColumns} FROM content WHERE ${where} AND stage = ?
           ORDER BY stage_changed_at DESC, id LIMIT ?`
        )
        .bind(...values, stage, BOARD_COLUMN_SIZE)
    ),
  ]);
  const totals = new Map(
    (counts?.results as { stage: Stage; total: number }[]).map((row) => [
      row.stage,
      row.total,
    ])
  );
  const recent = created?.results[0] as { today: number; week: number };
  const column = (stage: Stage) => ({
    total: totals.get(stage) ?? 0,
    items: (
      (columns[stages.indexOf(stage)]?.results ?? []) as SummaryRow[]
    ).map(toSummary),
  });
  return {
    columns: {
      idea: column("idea"),
      scripting: column("scripting"),
      created: column("created"),
      scheduled: column("scheduled"),
      posted: column("posted"),
    },
    createdToday: recent.today,
    createdThisWeek: recent.week,
  };
};

const parseCursor = (cursor: string) => {
  const split = cursor.indexOf("_");
  const createdAt = Number(cursor.slice(0, split));
  if (split < 1 || !Number.isSafeInteger(createdAt)) {
    throw new PipelineError(400, "bad_cursor", "That page link is not valid");
  }
  return { createdAt, id: cursor.slice(split + 1) };
};

export const listContent = async (
  { db, workspaceId }: Space,
  query: Omit<ContentListQuery, "archived"> & { archived?: boolean }
): Promise<ContentPage> => {
  const { where, values } = filters(workspaceId, query);
  const after = query.cursor ? parseCursor(query.cursor) : null;
  const { results } = await db
    .prepare(
      `SELECT ${summaryColumns} FROM content WHERE ${where}
       ${after ? "AND (created_at < ? OR (created_at = ? AND id > ?))" : ""}
       ORDER BY created_at DESC, id LIMIT ?`
    )
    .bind(
      ...values,
      ...(after ? [after.createdAt, after.createdAt, after.id] : []),
      query.limit + 1
    )
    .all<SummaryRow>();
  const rows = results.slice(0, query.limit);
  const last = rows.at(-1);
  return {
    data: rows.map(toSummary),
    nextCursor:
      results.length > query.limit && last
        ? `${last.created_at}_${last.id}`
        : null,
  };
};

export const getContent = async ({ db, workspaceId }: Space, id: string) => {
  const row = await db
    .prepare(
      `SELECT ${contentColumns} FROM content WHERE id = ? AND workspace_id = ?`
    )
    .bind(id, workspaceId)
    .first<ContentRow>();
  if (!row) {
    throw notFound("That content");
  }
  return toContent(row);
};

/** Repeating a create with the same external key returns the first result. */
export const createContent = async (
  space: Space,
  actor: Actor,
  input: ContentCreate
): Promise<{ content: Content; created: boolean }> => {
  const { db, workspaceId } = space;
  const id = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db
      .prepare(
        `INSERT INTO content (id, title, stage, format, platforms, tags, links, positioning,
           script, caption, external_key, created_by, created_at, updated_at, stage_changed_at,
           created_by_user_id, workspace_id, change_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13, ?13, ?14, ?15, ?1)
         ON CONFLICT (workspace_id, external_key) DO NOTHING`
      )
      .bind(
        id,
        input.title,
        input.stage ?? "idea",
        input.format ?? "reel",
        JSON.stringify(input.platforms ?? []),
        JSON.stringify(input.tags ?? []),
        JSON.stringify(input.links ?? []),
        input.positioning ?? "",
        input.script ?? "",
        input.caption ?? "",
        input.externalKey ?? null,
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
      subjectType: "content",
      subjectId: id,
    }),
  ]);
  const row = await db
    .prepare(
      `SELECT ${contentColumns} FROM content WHERE workspace_id = ?3 AND (id = ?1 OR (?2 IS NOT NULL AND external_key = ?2))`
    )
    .bind(id, input.externalKey ?? null, workspaceId)
    .first<ContentRow>();
  if (!row) {
    throw new Error("Created content could not be read back");
  }
  return { content: toContent(row), created: row.id === id };
};

const jsonFields = ["platforms", "tags", "links"] as const;

export const updateContent = async (
  space: Space,
  actor: Actor,
  id: string,
  input: ContentUpdate
): Promise<Content> => {
  const { db } = space;
  const current = await getContent(space, id);
  const now = Math.max(Date.now(), current.updatedAt + 1);
  const set: string[] = [];
  const values: (string | number | null)[] = [];
  const assign = (column: string, value: string | number | null) => {
    set.push(`${column} = ?`);
    values.push(value);
  };

  const writing = writingFields.filter(
    (field): field is WritingField =>
      input[field] !== undefined && input[field] !== current[field]
  );
  for (const field of writing) {
    assign(field, input[field]!);
  }
  let edited = writing.length > 0;
  if (input.format !== undefined && input.format !== current.format) {
    assign("format", input.format);
    edited = true;
  }
  for (const field of jsonFields) {
    const next = input[field] && JSON.stringify(input[field]);
    if (next !== undefined && next !== JSON.stringify(current[field])) {
      assign(field, next);
      edited = true;
    }
  }
  const moved = input.stage !== undefined && input.stage !== current.stage;
  if (moved) {
    assign("stage", input.stage!);
    assign("stage_changed_at", now);
  }
  const archiving =
    input.archived !== undefined &&
    input.archived !== (current.archivedAt !== null);
  if (archiving) {
    assign("archived_at", input.archived ? now : null);
  }
  if (writing.length && input.expectedVersion !== current.version) {
    throw versionConflict("content");
  }
  if (!set.length) {
    return current;
  }
  const changeId = crypto.randomUUID();
  assign("updated_at", now);
  assign("change_id", changeId);
  if (writing.length) {
    set.push("version = version + 1");
  }

  const entry = {
    changeId,
    at: now,
    actor,
    subjectType: "content",
    subjectId: id,
  } as const;
  const [updated] = await db.batch<ContentRow>([
    db
      .prepare(
        `UPDATE content SET ${set.join(", ")} WHERE id = ?
         ${writing.length ? "AND version = ?" : ""} RETURNING ${contentColumns}`
      )
      .bind(...values, id, ...(writing.length ? [current.version] : [])),
    ...(edited ? recordActivity(space, { ...entry, action: "edited" }) : []),
    ...(moved
      ? recordActivity(space, {
          ...entry,
          action: "moved",
          detail: `${stageLabels[current.stage]} → ${stageLabels[input.stage!]}`,
        })
      : []),
    ...(archiving
      ? recordActivity(space, {
          ...entry,
          action: input.archived ? "archived" : "restored",
        })
      : []),
  ]);
  const row = updated?.results[0];
  if (!row) {
    throw versionConflict("content");
  }
  return toContent(row);
};
