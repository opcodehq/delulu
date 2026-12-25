import {
  type ApiClient,
  applyTikTokOptions,
  makeComposerPostWrite,
  resolveWorkspaceAccounts,
  submissionGroupId,
} from "@delulu/client";
import {
  type Actor,
  type Content,
  type Stage,
  stageLabels,
} from "../shared/content.ts";
import type {
  Delivery,
  DeliveryTarget,
  DeluluAccount,
  DeluluMediaPage,
  PostStatus,
  SendRequest,
} from "../shared/delulu.ts";
import { recordActivity } from "./activity.ts";
import {
  clientFor,
  describe,
  reading,
  refusalMessage,
  run,
} from "./delulu-client.ts";
import type { Env } from "./env.ts";
import { forbidden, notFound, PipelineError } from "./errors.ts";
import type { Member } from "./identity.ts";
import type { Space } from "./space.ts";

const MEDIA_PAGE = 24;
const SYNC_BATCH = 10;
/** Many open tabs still ask Delulu about each post once a minute. */
const SYNC_EVERY = 60_000;
/** Drafts left in Delulu for a month stop being checked. */
const DRAFT_WINDOW = 30 * 24 * 60 * 60 * 1000;

const DELULU: Actor = { name: "Delulu", userId: null };

type PostWrite = ReturnType<typeof makeComposerPostWrite>;
type Post = Awaited<ReturnType<typeof readPost>>;
type SentAccount = Pick<DeluluAccount, "id" | "platform" | "name">;

interface Connection {
  readonly client: ApiClient;
  readonly space: Space;
}

const openConnection = (
  env: Env,
  member: Member,
  space: Space
): Connection => ({
  client: clientFor(env, member.token),
  space,
});

const readAccounts = async (
  { client, space: { workspaceId } }: Connection,
  ids?: readonly string[]
): Promise<DeluluAccount[]> => {
  const accounts = await resolveWorkspaceAccounts(
    (query) => run(client.connections.list({ params: { workspaceId }, query })),
    ids
  );
  return accounts.map((account) => ({
    id: account.id,
    platform: account.platform.toUpperCase(),
    name: account.displayName ?? account.username ?? account.profileId,
    image: account.profileImage,
  }));
};

export const listAccounts = (env: Env, member: Member, space: Space) =>
  reading(readAccounts(openConnection(env, member, space)));

export const listMedia = async (
  env: Env,
  member: Member,
  { workspaceId }: Space,
  offset: number
): Promise<DeluluMediaPage> => {
  const page = await reading(
    run(
      clientFor(env, member.token).media.list({
        params: { workspaceId },
        query: { limit: MEDIA_PAGE, offset },
      })
    )
  );
  const next = offset + page.data.length;
  return {
    data: page.data
      .filter((item) => item.status === "ready")
      .map((item) => ({
        id: item.id,
        url: item.url,
        type: item.mediaType,
        thumbnail:
          item.thumbnails[0] ?? (item.mediaType === "image" ? item.url : null),
        createdAt: item.createdAt,
      })),
    nextOffset: page.data.length > 0 && next < page.total ? next : null,
  };
};

interface DeliveryRow {
  id: string;
  content_id: string;
  workspace_id: string;
  request: string;
  accounts: string;
  state: Delivery["state"];
  post_id: string | null;
  post_status: PostStatus | null;
  targets: string;
  scheduled_at: number | null;
  error: string | null;
  sent_by: string;
  sent_by_user_id: string;
  created_at: number;
}

const toDelivery = (row: DeliveryRow, appUrl: string): Delivery => ({
  id: row.id,
  contentId: row.content_id,
  state: row.state,
  postId: row.post_id,
  postUrl: row.post_id
    ? `${appUrl}/post/${encodeURIComponent(row.post_id)}`
    : null,
  postStatus: row.post_status,
  targets: JSON.parse(row.targets) as DeliveryTarget[],
  scheduledAt: row.scheduled_at,
  error: row.error,
  sentBy: { name: row.sent_by, userId: row.sent_by_user_id },
  createdAt: row.created_at,
});

export const listDeliveries = async (
  env: Env,
  { db, workspaceId }: Space,
  contentId: string
) => {
  const { results } = await db
    .prepare(
      "SELECT * FROM deliveries WHERE content_id = ? AND workspace_id = ? AND state <> 'dismissed' ORDER BY created_at DESC, id"
    )
    .bind(contentId, workspaceId)
    .all<DeliveryRow>();
  return results.map((row) => toDelivery(row, env.DELULU_APP_URL));
};

const findDelivery = async ({ db, workspaceId }: Space, id: string) => {
  const row = await db
    .prepare("SELECT * FROM deliveries WHERE id = ? AND workspace_id = ?")
    .bind(id, workspaceId)
    .first<DeliveryRow>();
  if (!row) {
    throw notFound("That post");
  }
  return row;
};

const readPost = ({ client, space: { workspaceId } }: Connection, id: string) =>
  run(client.posts.get({ params: { workspaceId, id } }));

const stageFor = (status: PostStatus): Stage | null => {
  if (status === "scheduled" || status === "publishing") {
    return "scheduled";
  }
  return status === "published" || status === "partially_failed"
    ? "posted"
    : null;
};

/** Saves what Delulu reports, and moves the content when the status changed. */
const applyPost = async (space: Space, row: DeliveryRow, post: Post) => {
  const { db } = space;
  if (post.workspaceId !== row.workspace_id) {
    throw new Error("Delulu returned a post from another workspace");
  }
  const accounts = new Map(
    (JSON.parse(row.accounts) as SentAccount[]).map((item) => [item.id, item])
  );
  const targets: DeliveryTarget[] = post.targets.map((target) => {
    const account = accounts.get(target.connectionId);
    return {
      platform: account?.platform ?? target.settings.platform,
      name: account?.name ?? "Another account",
      status: target.status,
      url: target.platformPostUrl ?? null,
      error: target.error,
    };
  });
  const times = post.targets.flatMap((target) =>
    target.scheduledAt ? [Date.parse(target.scheduledAt)] : []
  );
  const now = Date.now();
  const stage = stageFor(post.status);
  const changeId = crypto.randomUUID();
  // The database compares, not this request, because another check may have
  // finished meanwhile. These run before the delivery itself is updated.
  await db.batch([
    db
      .prepare(
        `INSERT INTO activity (at, workspace_id, actor, actor_user_id, action, subject_type, subject_id, detail)
         SELECT ?1, workspace_id, sent_by, sent_by_user_id, 'sent', 'content', content_id, ?2
         FROM deliveries WHERE id = ?3 AND post_id IS NULL`
      )
      .bind(
        now,
        [...accounts.values()].map(({ name }) => name).join(", "),
        row.id
      ),
    // Only a new status moves the card, so a manual move afterwards sticks.
    ...(stage
      ? [
          db
            .prepare(
              `UPDATE content SET stage = ?1, stage_changed_at = ?2, updated_at = ?2, change_id = ?3
               WHERE id = ?4 AND stage <> ?1 AND EXISTS (
                 SELECT 1 FROM deliveries WHERE id = ?5 AND post_status IS NOT ?6)`
            )
            .bind(stage, now, changeId, row.content_id, row.id, post.status),
          ...recordActivity(space, {
            changeId,
            at: now,
            actor: DELULU,
            action: "moved",
            subjectType: "content",
            subjectId: row.content_id,
            detail: `to ${stageLabels[stage]}`,
          }),
        ]
      : []),
    db
      .prepare(
        `UPDATE deliveries SET state = 'accepted', post_id = ?, post_status = ?, targets = ?,
           scheduled_at = ?, error = NULL, updated_at = ?, checked_at = ? WHERE id = ?`
      )
      .bind(
        post.id,
        post.status,
        JSON.stringify(targets),
        times.length ? Math.min(...times) : null,
        now,
        now,
        row.id
      ),
  ]);
};

/**
 * Sends the saved request. Safe to repeat: Delulu deduplicates by its ID. Only
 * a refused first attempt proves nothing was created. A refused repeat says
 * nothing about the attempt before it, so that send stays unconfirmed.
 */
const submit = async (
  connection: Connection,
  row: DeliveryRow,
  attempt: "first" | "repeat"
) => {
  let post: Post;
  try {
    post = await run(
      connection.client.posts.create({
        params: { workspaceId: connection.space.workspaceId },
        payload: JSON.parse(row.request) as PostWrite,
      })
    );
  } catch (error) {
    const refusal = refusalMessage(error);
    if (!refusal) {
      console.error("Delulu send is unconfirmed", row.id, describe(error));
    }
    await connection.space.db
      .prepare(
        "UPDATE deliveries SET state = ?, error = ?, updated_at = ? WHERE id = ? AND post_id IS NULL"
      )
      .bind(
        refusal && attempt === "first" ? "rejected" : "unconfirmed",
        refusal ??
          "Delulu did not confirm this post. Check again to find out what happened. It will not post twice.",
        Date.now(),
        row.id
      )
      .run();
    return;
  }
  await applyPost(connection.space, row, post);
};

export const sendToDelulu = async (
  env: Env,
  member: Member,
  space: Space,
  content: Content,
  input: SendRequest
) => {
  const { db, workspaceId } = space;
  const connection = openConnection(env, member, space);
  const accounts = await reading(readAccounts(connection, input.accountIds));
  const { id } = input;
  let request: PostWrite;
  try {
    request = makeComposerPostWrite({
      idempotencyKey: id,
      defaultGroupId: await submissionGroupId(workspaceId, id),
      source: "api",
      intent: input.mode,
      scheduledAt: input.scheduledAt ?? null,
      segments: [
        {
          text: input.text,
          title: content.title,
          media: input.mediaIds.map((mediaId) => ({ id: mediaId })),
        },
      ],
      connections: applyTikTokOptions(
        accounts.map(({ id: accountId, platform }) => ({
          id: accountId,
          platform,
        })),
        input.tikTokAudience ? { privacy: input.tikTokAudience } : undefined
      ),
    });
  } catch (cause) {
    throw new PipelineError(
      422,
      "invalid_post",
      cause instanceof Error ? cause.message : "This post is not valid",
      { cause }
    );
  }
  const now = Date.now();
  const row: DeliveryRow = {
    id,
    content_id: content.id,
    workspace_id: workspaceId,
    request: JSON.stringify(request),
    accounts: JSON.stringify(
      accounts.map(
        ({ id: accountId, platform, name }): SentAccount => ({
          id: accountId,
          platform,
          name,
        })
      )
    ),
    state: "unconfirmed",
    post_id: null,
    post_status: null,
    targets: "[]",
    scheduled_at: input.scheduledAt ? Date.parse(input.scheduledAt) : null,
    error: null,
    sent_by: member.user.name,
    sent_by_user_id: member.user.id,
    created_at: now,
  };
  const inserted = await db
    .prepare(
      `INSERT INTO deliveries (id, content_id, workspace_id, request, accounts, state,
         scheduled_at, sent_by, sent_by_user_id, created_at, updated_at, checked_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 'unconfirmed', ?6, ?7, ?8, ?9, ?9, ?9)
       ON CONFLICT DO NOTHING`
    )
    .bind(
      row.id,
      row.content_id,
      row.workspace_id,
      row.request,
      row.accounts,
      row.scheduled_at,
      row.sent_by,
      row.sent_by_user_id,
      now
    )
    .run();
  if (!inserted.meta.changes) {
    const earlier = await db
      .prepare(
        "SELECT * FROM deliveries WHERE id = ? AND content_id = ? AND workspace_id = ?"
      )
      .bind(id, content.id, workspaceId)
      .first<DeliveryRow>();
    if (!earlier) {
      throw new PipelineError(
        409,
        "send_unconfirmed",
        "An earlier send is still unconfirmed. Check it before posting again."
      );
    }
    // The browser is repeating an attempt whose answer it never got.
    if (earlier.request !== row.request) {
      throw new PipelineError(
        409,
        "already_sent",
        "Your first attempt went out before you changed this. Close this to see it."
      );
    }
    return toDelivery(earlier, env.DELULU_APP_URL);
  }
  // This attempt replaces any earlier one that Delulu refused.
  await db
    .prepare(
      "UPDATE deliveries SET state = 'dismissed' WHERE content_id = ? AND state = 'rejected'"
    )
    .bind(content.id)
    .run();
  await submit(connection, row, "first");
  return toDelivery(await findDelivery(space, id), env.DELULU_APP_URL);
};

/** Confirms an uncertain send, or reads the latest status of an accepted one. */
export const refreshDelivery = async (
  env: Env,
  member: Member,
  space: Space,
  id: string
) => {
  const row = await findDelivery(space, id);
  const connection = openConnection(env, member, space);
  if (row.post_id) {
    await applyPost(
      space,
      row,
      await reading(readPost(connection, row.post_id))
    );
  } else if (row.state === "unconfirmed") {
    // Delulu may never have had it, and would then post it as whoever asks.
    if (row.sent_by_user_id !== member.user.id) {
      throw forbidden(
        `Only ${row.sent_by} can check this, because checking may post it.`
      );
    }
    await submit(connection, row, "repeat");
  }
  return toDelivery(await findDelivery(space, id), env.DELULU_APP_URL);
};

/**
 * Hides a refused post. Hiding an unconfirmed one allows another send although
 * the first may be live, so it needs the person to say they accept that.
 */
export const dismissDelivery = async (
  { db, workspaceId }: Space,
  id: string,
  acceptDuplicate: boolean
) => {
  const result = await db
    .prepare(
      `UPDATE deliveries SET state = 'dismissed', updated_at = ?
       WHERE id = ? AND workspace_id = ? AND (state = 'rejected' OR (state = 'unconfirmed' AND ?))`
    )
    .bind(Date.now(), id, workspaceId, acceptDuplicate ? 1 : 0)
    .run();
  if (!result.meta.changes) {
    const { state } = await findDelivery({ db, workspaceId }, id);
    throw state === "unconfirmed"
      ? new PipelineError(
          409,
          "may_be_live",
          "This may already be posted. Check it before posting again."
        )
      : notFound("That unconfirmed post");
  }
};

/**
 * Catches up on accepted posts that have not settled, and says whether any
 * changed. Runs while someone has Pipeline open, because it reads Delulu as
 * them. Unconfirmed sends wait for a person.
 */
export const syncDeliveries = async (
  env: Env,
  member: Member,
  space: Space
) => {
  const now = Date.now();
  // Claiming the rows first keeps two tabs from checking the same posts.
  const { results } = await space.db
    .prepare(
      `UPDATE deliveries SET checked_at = ?1 WHERE id IN (
         SELECT id FROM deliveries
         WHERE workspace_id = ?2 AND state = 'accepted' AND checked_at <= ?3
           AND (post_status <> 'draft' OR created_at > ?4)
           AND post_status NOT IN ('published', 'partially_failed', 'failed')
         ORDER BY checked_at LIMIT ?5)
       RETURNING *`
    )
    .bind(
      now,
      space.workspaceId,
      now - SYNC_EVERY,
      now - DRAFT_WINDOW,
      SYNC_BATCH
    )
    .all<DeliveryRow>();
  const changed = await Promise.all(
    results.map(async (row) => {
      try {
        const latest = await refreshDelivery(env, member, space, row.id);
        // Times, links and errors can change while the status does not.
        return (
          JSON.stringify(latest) !==
          JSON.stringify(toDelivery(row, env.DELULU_APP_URL))
        );
      } catch (error) {
        console.error("Could not refresh delivery", row.id, describe(error));
        return false;
      }
    })
  );
  return { changed: changed.includes(true) };
};
