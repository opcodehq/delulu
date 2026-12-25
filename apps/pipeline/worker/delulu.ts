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
const LOOKUP_PAGE = 100;
const LOOKUP_LIMIT = 2000;
/** How far Delulu's clock and this one may disagree. */
const CLOCK_SKEW = 5 * 60_000;
const SYNC_BATCH = 10;
/** Many open tabs still ask Delulu about each post once a minute. */
const SYNC_EVERY = 60_000;
/** Drafts and failed posts can move on in Delulu, but not after a month. */
const QUIET_WINDOW = 30 * 24 * 60 * 60 * 1000;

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
  input: string;
  created_at: number;
  updated_at: number;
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

/**
 * Saves what Delulu reports, and moves the content when the status changed.
 * False means a newer answer was saved meanwhile, so nothing was.
 */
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
  // Another check may have finished since this one read the delivery. Then this
  // answer may be the older of the two, so all of it is dropped. The database
  // compares, and the delivery itself is updated last.
  const current = "id = ? AND (post_id IS NULL OR updated_at = ?)";
  const results = await db.batch([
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
    // Only a new status moves the card, so a manual move afterwards sticks. And
    // only the newest post does, so an older one cannot pull it back.
    ...(stage
      ? [
          db
            .prepare(
              `UPDATE content SET stage = ?1, stage_changed_at = ?2, updated_at = ?2, change_id = ?3
               WHERE id = ?4 AND stage <> ?1 AND EXISTS (
                 SELECT 1 FROM deliveries WHERE ${current} AND post_status IS NOT ?)
               AND NOT EXISTS (
                 SELECT 1 FROM deliveries newer JOIN deliveries this ON this.id = ?
                 WHERE newer.content_id = this.content_id AND newer.state = 'accepted'
                   AND newer.created_at > this.created_at
                   AND newer.post_status IN ('scheduled', 'publishing', 'published', 'partially_failed'))`
            )
            .bind(
              stage,
              now,
              changeId,
              row.content_id,
              row.id,
              row.updated_at,
              post.status,
              row.id
            ),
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
           scheduled_at = ?, error = NULL, updated_at = max(?, updated_at + 1), checked_at = ?
         WHERE ${current}`
      )
      .bind(
        post.id,
        post.status,
        JSON.stringify(targets),
        times.length ? Math.min(...times) : null,
        now,
        now,
        row.id,
        row.updated_at
      ),
  ]);
  return Boolean(results.at(-1)?.meta.changes);
};

/**
 * Sends the saved request. Safe to repeat: Delulu deduplicates by its ID. A
 * refusal proves nothing was created only if no other attempt was ever made,
 * because it says nothing about those.
 */
const submit = async (connection: Connection, row: DeliveryRow) => {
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
        `UPDATE deliveries SET error = ?, updated_at = ?,
           state = CASE WHEN ? AND attempts = 1 THEN 'rejected' ELSE state END
         WHERE id = ? AND state = 'unconfirmed'`
      )
      .bind(
        refusal ??
          "Delulu did not confirm this post. Check again to find out what happened. It will not post twice.",
        Date.now(),
        refusal ? 1 : 0,
        row.id
      )
      .run();
    return;
  }
  await applyPost(connection.space, row, post);
};

/**
 * Looks for the post in Delulu, newest first, without sending anything. Null
 * means it is not there, and undefined that there was too much to look through.
 */
const findSent = async (
  { client, space: { workspaceId } }: Connection,
  row: DeliveryRow
) => {
  for (let offset = 0; offset < LOOKUP_LIMIT; offset += LOOKUP_PAGE) {
    const { data } = await run(
      client.posts.list({
        params: { workspaceId },
        query: { limit: LOOKUP_PAGE, offset },
      })
    );
    const post = data.find((item) => item.externalSubmissionId === row.id);
    if (post) {
      return post;
    }
    const oldest = data.at(-1);
    if (
      data.length < LOOKUP_PAGE ||
      !oldest ||
      Date.parse(oldest.createdAt) < row.created_at - CLOCK_SKEW
    ) {
      return null;
    }
  }
};

/** The saved result, when the browser repeats an attempt it got no answer to. */
const findAttempt = async (
  env: Env,
  { db, workspaceId }: Space,
  contentId: string,
  input: SendRequest
) => {
  const earlier = await db
    .prepare(
      "SELECT * FROM deliveries WHERE id = ? AND content_id = ? AND workspace_id = ?"
    )
    .bind(input.id, contentId, workspaceId)
    .first<DeliveryRow>();
  if (!earlier) {
    return null;
  }
  if (earlier.state === "dismissed") {
    throw new PipelineError(
      409,
      "dismissed",
      "This attempt was dismissed. Close this and start again to post."
    );
  }
  if (earlier.input !== JSON.stringify(input)) {
    throw new PipelineError(
      409,
      "already_sent",
      "Your first attempt went out before you changed this. Close this to see it."
    );
  }
  return toDelivery(earlier, env.DELULU_APP_URL);
};

export const sendToDelulu = async (
  env: Env,
  member: Member,
  space: Space,
  content: Content,
  input: SendRequest
) => {
  const { db, workspaceId } = space;
  // Before anything that may have changed since, such as the accounts.
  const attempt = await findAttempt(env, space, content.id, input);
  if (attempt) {
    return attempt;
  }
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
    input: JSON.stringify(input),
    created_at: now,
    updated_at: now,
  };
  const inserted = await db
    .prepare(
      `INSERT INTO deliveries (id, content_id, workspace_id, request, accounts, state,
         scheduled_at, sent_by, sent_by_user_id, created_at, updated_at, checked_at, input)
       VALUES (?1, ?2, ?3, ?4, ?5, 'unconfirmed', ?6, ?7, ?8, ?9, ?9, ?9, ?10)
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
      now,
      row.input
    )
    .run();
  if (!inserted.meta.changes) {
    // The same attempt may have arrived twice at once.
    const twin = await findAttempt(env, space, content.id, input);
    if (twin) {
      return twin;
    }
    throw new PipelineError(
      409,
      "send_unconfirmed",
      "An earlier send is still unconfirmed. Check it before posting again."
    );
  }
  // This attempt replaces any earlier one that Delulu refused.
  await db
    .prepare(
      "UPDATE deliveries SET state = 'dismissed' WHERE content_id = ? AND state = 'rejected'"
    )
    .bind(content.id)
    .run();
  await submit(connection, row);
  return toDelivery(await findDelivery(space, id), env.DELULU_APP_URL);
};

/** Confirms an uncertain send, or reads the latest status of an accepted one. */
export const refreshDelivery = async (
  env: Env,
  member: Member,
  space: Space,
  id: string
) => {
  let row = await findDelivery(space, id);
  const connection = openConnection(env, member, space);
  if (row.post_id) {
    // When another check saved its answer first, ask again: either of the two
    // answers may have been the newer one.
    for (let tries = 0; tries < 3; tries += 1) {
      const post = await reading(readPost(connection, row.post_id!));
      if (await applyPost(space, row, post)) {
        break;
      }
      row = await findDelivery(space, id);
    }
  } else if (row.state === "unconfirmed") {
    const post = await reading(findSent(connection, row));
    if (post) {
      await applyPost(space, row, post);
    } else if (row.sent_by_user_id === member.user.id) {
      const repeating = await space.db
        .prepare(
          "UPDATE deliveries SET attempts = attempts + 1 WHERE id = ? AND state = 'unconfirmed'"
        )
        .bind(id)
        .run();
      if (repeating.meta.changes) {
        await submit(connection, row);
      }
    } else {
      // Delulu would post it with this person's role instead of the sender's.
      throw forbidden(
        post === null
          ? `This is not in Delulu yet. Only ${row.sent_by} can send it again.`
          : `Too many newer posts to look through. Find it in Delulu, or ask ${row.sent_by} to check.`
      );
    }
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
           AND post_status <> 'published'
           AND (post_status NOT IN ('draft', 'partially_failed', 'failed') OR created_at > ?4)
         ORDER BY checked_at LIMIT ?5)
       RETURNING *`
    )
    .bind(
      now,
      space.workspaceId,
      now - SYNC_EVERY,
      now - QUIET_WINDOW,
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
