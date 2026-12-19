import {
  blueskyPostUri,
  parseBlueskyPost,
} from "@delulu/core/publishing/bluesky";
import {
  type BlueskySettings,
  blueskyPostRef,
} from "@delulu/core/publishing/post";
import { z } from "zod";
import { apiError, networkError, publishRejected } from "../../errors";
import { PROVIDER } from "./constants";

const postView = z.object({
  posts: z.tuple([
    blueskyPostRef.extend({
      author: z.object({ did: z.string(), handle: z.string().max(253) }),
      record: z.object({
        $type: z.literal("app.bsky.feed.post"),
        text: z.string().max(3000),
        reply: z.object({ root: blueskyPostRef }).optional(),
      }),
    }),
  ]),
});
async function readPublic(method: string, params: Record<string, string>) {
  const url = new URL("https://public.api.bsky.app/xrpc/" + method);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url.toString(), {
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw apiError(PROVIDER, response.status);
  }
  return response.json() as Promise<unknown>;
}

export async function resolveBlueskyPost(link: string) {
  const parsed = parseBlueskyPost(link);
  if (!parsed) {
    throw publishRejected(PROVIDER, "Enter a Bluesky post link or AT URI");
  }
  const { actor, key } = parsed;
  const byHandle = !actor.startsWith("did:");
  const did = byHandle
    ? z.object({ did: z.string() }).safeParse(
        await readPublic("com.atproto.identity.resolveHandle", {
          handle: actor,
        })
      ).data?.did
    : actor;
  const uri = `at://${did}/app.bsky.feed.post/${key}`;
  if (!(did && blueskyPostUri.test(uri))) {
    throw publishRejected(PROVIDER, "Bluesky account unavailable");
  }
  const data = await readPublic("app.bsky.feed.getPosts", { uris: uri });
  if (z.object({ posts: z.tuple([]) }).safeParse(data).success) {
    throw publishRejected(PROVIDER, "The Bluesky post is no longer available");
  }
  const view = postView.safeParse(data).data?.posts[0];
  if (!view) {
    throw networkError(PROVIDER, "post lookup");
  }
  if (
    view.uri !== uri ||
    view.author.did !== did ||
    (byHandle && view.author.handle.toLowerCase() !== actor)
  ) {
    throw publishRejected(
      PROVIDER,
      "Bluesky returned a different post or author"
    );
  }
  const post = { uri, cid: view.cid };
  return {
    post,
    root: view.record.reply?.root ?? post,
    handle: view.author.handle,
    text: view.record.text,
  };
}

export async function verifyBlueskyPost(
  reference: NonNullable<BlueskySettings["reference"]>
) {
  const { post, root } = await resolveBlueskyPost(reference.post.uri);
  if (
    post.cid !== reference.post.cid ||
    root.uri !== reference.root.uri ||
    root.cid !== reference.root.cid
  ) {
    throw publishRejected(
      PROVIDER,
      "The referenced Bluesky post changed. Review it again before publishing."
    );
  }
}
