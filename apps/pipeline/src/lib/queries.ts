import {
  infiniteQueryOptions,
  QueryClient,
  queryOptions,
  useMutation,
} from "@tanstack/react-query";
import { startOfDay, startOfWeek } from "date-fns";
import { toast } from "sonner";
import type {
  ActivityPage,
  AgentToken,
  Board,
  Content,
  ContentPage,
  ContentSummary,
  Doc,
  DocSummary,
  Stage,
} from "../../shared/content.ts";
import type {
  Delivery,
  DeluluAccount,
  DeluluMediaPage,
} from "../../shared/delulu.ts";
import type { Session } from "../../shared/session.ts";
import { ApiError, api, errorMessage } from "./api.ts";

/** Agents write while the page is open, so visible lists keep themselves fresh. */
const LIVE = 15_000;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5000,
      retry: (count, error) =>
        count < 2 &&
        !(
          error instanceof ApiError &&
          error.status >= 400 &&
          error.status < 500
        ),
    },
  },
});

export const sessionQuery = (userId: string) =>
  queryOptions({
    queryKey: ["session", userId],
    queryFn: () => api.get<Session>("/session"),
    staleTime: Number.POSITIVE_INFINITY,
  });

/** Follows sent posts while Pipeline is open, and refreshes what they moved. */
export const syncQuery = queryOptions({
  queryKey: ["sync"],
  queryFn: async () => {
    const { changed } = await api.post<{ changed: boolean }>(
      "/deliveries/sync"
    );
    if (changed) {
      refreshLists();
      queryClient.invalidateQueries({ queryKey: ["deliveries"] });
    }
    return changed;
  },
  retry: false,
  refetchInterval: 60_000,
});

export interface Filters {
  readonly search?: string;
  readonly platform?: string;
  readonly format?: string;
  readonly tag?: string;
  readonly stage?: string;
  readonly archived?: string;
}
export const toQuery = (values: object) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== "") {
      query.set(key, String(value));
    }
  }
  return query.toString();
};

export const boardQuery = (filters: Filters) =>
  queryOptions({
    queryKey: ["board", filters],
    queryFn: () => {
      const now = new Date();
      return api.get<Board>(
        `/board?${toQuery({
          ...filters,
          today: startOfDay(now).getTime(),
          week: startOfWeek(now, { weekStartsOn: 1 }).getTime(),
        })}`
      );
    },
    refetchInterval: LIVE,
    placeholderData: (previous) => previous,
  });

export const libraryQuery = (filters: Filters) =>
  infiniteQueryOptions({
    queryKey: ["library", filters],
    queryFn: ({ pageParam }) =>
      api.get<ContentPage>(
        `/content?${toQuery({ ...filters, cursor: pageParam })}`
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor,
    refetchInterval: LIVE,
    placeholderData: (previous) => previous,
  });

export const contentQuery = (id: string) =>
  queryOptions({
    queryKey: ["content", id],
    queryFn: () => api.get<Content>(`/content/${id}`),
    refetchInterval: LIVE,
  });

export const docsQuery = queryOptions({
  queryKey: ["docs"],
  queryFn: () => api.get<DocSummary[]>("/docs"),
  refetchInterval: LIVE,
});
export const docQuery = (id: string) =>
  queryOptions({
    queryKey: ["doc", id],
    queryFn: () => api.get<Doc>(`/docs/${id}`),
    refetchInterval: LIVE,
  });

export const activityQuery = (subjectId?: string) =>
  infiniteQueryOptions({
    queryKey: ["activity", subjectId ?? "all"],
    queryFn: ({ pageParam }) =>
      api.get<ActivityPage>(
        `/activity?${toQuery({ subjectId, cursor: pageParam || undefined })}`
      ),
    initialPageParam: 0,
    getNextPageParam: (page) => page.nextCursor,
    refetchInterval: LIVE,
  });

export const tokensQuery = queryOptions({
  queryKey: ["tokens"],
  queryFn: () => api.get<AgentToken[]>("/tokens"),
});
export const accountsQuery = queryOptions({
  queryKey: ["delulu", "accounts"],
  queryFn: () => api.get<DeluluAccount[]>("/delulu/accounts"),
  staleTime: 60_000,
});
export const mediaQuery = infiniteQueryOptions({
  queryKey: ["delulu", "media"],
  queryFn: ({ pageParam }) =>
    api.get<DeluluMediaPage>(`/delulu/media?offset=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (page) => page.nextOffset,
});
export const deliveriesQuery = (contentId: string) =>
  queryOptions({
    queryKey: ["deliveries", contentId],
    queryFn: () => api.get<Delivery[]>(`/content/${contentId}/deliveries`),
  });

export const refreshLists = () => {
  for (const key of ["board", "library", "activity"]) {
    queryClient.invalidateQueries({ queryKey: [key] });
  }
};

export const contentSaved = (content: Content) => {
  queryClient.setQueryData(contentQuery(content.id).queryKey, content);
  refreshLists();
};

const moveCard = (board: Board, card: ContentSummary, stage: Stage): Board => {
  const from = board.columns[card.stage];
  const to = board.columns[stage];
  return {
    ...board,
    columns: {
      ...board.columns,
      [card.stage]: {
        total: from.total - 1,
        items: from.items.filter((item) => item.id !== card.id),
      },
      [stage]: {
        total: to.total + 1,
        items: [{ ...card, stage, stageChangedAt: Date.now() }, ...to.items],
      },
    },
  };
};

/** Moves the card at once and puts it back if the server refuses. */
export const useMoveCard = () =>
  useMutation({
    mutationFn: ({ card, stage }: { card: ContentSummary; stage: Stage }) =>
      api.patch<Content>(`/content/${card.id}`, { stage }),
    onMutate: async ({ card, stage }) => {
      await queryClient.cancelQueries({ queryKey: ["board"] });
      const previous = queryClient.getQueriesData<Board>({
        queryKey: ["board"],
      });
      queryClient.setQueriesData<Board>(
        { queryKey: ["board"] },
        (board) => board && moveCard(board, card, stage)
      );
      return previous;
    },
    onError: (error, _input, previous) => {
      for (const [key, board] of previous ?? []) {
        queryClient.setQueryData(key, board);
      }
      toast.error(errorMessage(error));
    },
    onSuccess: contentSaved,
  });
