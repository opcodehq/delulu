import { z } from "zod";
import { apiError, invalidMedia, networkError } from "../../errors";
import { API_BASE, PROVIDER } from "./constants";

const id = z.string().regex(/^\d{1,64}$/);
const querySchema = z.object({
  boardId: id.optional(),
  bookmark: z.string().min(1).max(4096).optional(),
});
const pageSize = 50;
const page = z.object({
  items: z
    .array(
      z.object({
        id,
        is_ads_only: z.boolean().optional(),
        name: z.string().trim().min(1).max(512),
      })
    )
    .max(pageSize),
  bookmark: querySchema.shape.bookmark.nullable(),
});

export async function pinterestDestinations(
  token: string,
  query: z.infer<typeof querySchema>,
  deadline?: AbortSignal
) {
  const parsed = querySchema.safeParse(query);
  if (!parsed.success) {
    throw invalidMedia(PROVIDER, "Invalid Pinterest destination query");
  }
  const { boardId, bookmark } = parsed.data;
  const url = new URL(
    API_BASE + (boardId ? `/boards/${boardId}/sections` : "/boards")
  );
  url.searchParams.set("page_size", String(pageSize));
  if (bookmark) {
    url.searchParams.set("bookmark", bookmark);
  }
  const response = await fetch(url.toString(), {
    headers: { authorization: "Bearer " + token },
    redirect: "manual",
    signal: deadline
      ? AbortSignal.any([deadline, AbortSignal.timeout(15_000)])
      : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw apiError(PROVIDER, response.status);
  }
  const data = page.safeParse(await response.json()).data;
  if (
    !data ||
    (bookmark && data.bookmark === bookmark) ||
    new Set(data.items.map((item) => item.id)).size !== data.items.length
  ) {
    throw networkError(PROVIDER, "destination lookup");
  }
  return {
    items: data.items
      .filter((item) => !item.is_ads_only)
      .map(({ id, name }) => ({ id, name })),
    bookmark: data.bookmark ?? null,
  };
}

export async function hasPinterestSection(
  token: string,
  boardId: string,
  sectionId: string
) {
  const deadline = AbortSignal.timeout(30_000);
  const seen = new Set<string>();
  let bookmark: string | undefined;
  for (;;) {
    deadline.throwIfAborted();
    const result = await pinterestDestinations(
      token,
      { boardId, bookmark },
      deadline
    );
    if (result.items.some((item) => item.id === sectionId)) {
      return true;
    }
    if (!result.bookmark) {
      return false;
    }
    if (seen.has(result.bookmark)) {
      throw networkError(PROVIDER, "section pagination");
    }
    bookmark = result.bookmark;
    seen.add(bookmark);
  }
}
