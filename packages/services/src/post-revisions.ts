import { ConflictError, type PostWrite } from "@delulu/contracts";
import { makeId, PostRevisionId } from "@delulu/core";
import { canReplacePublicationTarget } from "@delulu/core/domain/post-revision";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { PostActor } from "./posts";

type RevisionWrite = typeof PostWrite.Type;

/** Caller holds the parent post lock before acquiring any target locks. */
export const assertReplaceablePlan = Effect.fn("assertReplaceablePlan")(
  function* (postId: string) {
    const sql = yield* SqlClient.SqlClient;
    const targets = yield* sql<{
      id: string;
      status: string;
      attempts: number;
      retrySafe: boolean;
      providerState: Record<string, unknown>;
      platformPostId: string | null;
      postedAt: Date | null;
    }>`SELECT id, status, attempts, retry_safe, provider_state, platform_post_id, posted_at FROM post_targets
      WHERE post_id = ${postId} AND superseded_at IS NULL ORDER BY id FOR UPDATE`;
    if (targets.some((target) => !canReplacePublicationTarget(target))) {
      return yield* new ConflictError({
        message:
          "This publication has started. Save a draft or create a new post; its execution history cannot be replaced.",
        resource: "post",
      });
    }
    return targets;
  }
);

export const appendPostRevision = Effect.fn("appendPostRevision")(
  function* (input: {
    readonly postId: string;
    readonly previousVersion: number;
    readonly actor: PostActor;
    readonly value: RevisionWrite;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const revisionId = makeId(PostRevisionId);
    const version = input.previousVersion + 1;
    yield* sql`INSERT INTO post_revisions
      (id, post_id, revision_number, content, target_plan, created_by_member_id)
      VALUES (${revisionId}, ${input.postId}, ${version},
        ${JSON.stringify({ groups: input.value.groups })}::jsonb,
        ${JSON.stringify(input.value.targets)}::jsonb, ${input.actor.memberId})`;
    yield* sql`UPDATE posts SET content = ${JSON.stringify({ groups: input.value.groups })}::jsonb,
      draft_revision_id = ${revisionId}, draft_version = ${version}
      WHERE id = ${input.postId}`;
    return revisionId;
  }
);
