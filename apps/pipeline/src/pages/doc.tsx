import { Button } from "@delulu/design-system/components/ui/button";
import { Skeleton } from "@delulu/design-system/components/ui/skeleton";
import { Icon } from "@delulu/design-system/providers/icon";
import { Archive02Icon } from "@delulu/icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { useLocation } from "wouter";
import type { Doc } from "../../shared/content.ts";
import { Frame, Rails } from "../components/page.tsx";
import { ConflictBanner, SaveState } from "../components/save-state.tsx";
import { LoadError } from "../components/states.tsx";
import { TitleInput } from "../components/title-input.tsx";
import {
  useWritingMode,
  WritingArea,
  WritingTools,
} from "../editor/writing-area.tsx";
import { ApiError, api, errorMessage } from "../lib/api.ts";
import { docQuery, docsQuery, queryClient } from "../lib/queries.ts";
import { fullTime } from "../lib/time.ts";
import { useAutosaved } from "../lib/use-autosaved.ts";

const docSaved = (doc: Doc) => {
  queryClient.setQueryData(docQuery(doc.id).queryKey, doc);
  queryClient.invalidateQueries({ queryKey: docsQuery.queryKey });
  queryClient.invalidateQueries({ queryKey: ["activity"] });
};

export const useCreateDoc = () => {
  const [, navigate] = useLocation();
  return useMutation({
    mutationFn: (input: { title: string; body?: string }) =>
      api.post<Doc>("/docs", input),
    onSuccess: (doc) => {
      docSaved(doc);
      navigate(`/docs/${doc.id}`);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
};

const DocEditor = ({ doc }: { doc: Doc }) => {
  const [, navigate] = useLocation();
  const path = `/docs/${doc.id}`;
  const { saver, value, status, error } = useAutosaved<
    Doc,
    Pick<Doc, "title" | "body">
  >("doc", doc, {
    save: (patch) => api.patch<Doc>(path, patch),
    load: () => api.get<Doc>(path),
    onSaved: docSaved,
  });
  const archive = useMutation({
    mutationFn: async (archived: boolean) => {
      if (!(await saver.flush())) {
        throw new ApiError(0, "unsaved", "Your latest text is not saved yet");
      }
      return api.patch<Doc>(path, { archived });
    },
    onSuccess: (saved) => {
      docSaved(saved);
      if (saved.archivedAt !== null) {
        navigate("/");
        toast("Doc archived", {
          action: { label: "Undo", onClick: () => archive.mutate(false) },
        });
      }
    },
    onError: (failure) => toast.error(errorMessage(failure)),
  });
  const archived = doc.archivedAt !== null;
  const mode = useWritingMode(value.body);
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-11 shrink-0 items-center gap-1 border-b px-1.5 max-md:h-14">
        <span className="truncate px-2 text-muted-foreground text-xs">
          Edited {fullTime(value.updatedAt)}
        </span>
        <span className="flex-1" />
        <SaveState error={error} status={status} />
        <WritingTools label="Doc" mode={mode} value={value.body} />
        <Button
          aria-label={archived ? "Restore" : "Archive"}
          className="text-muted-foreground"
          onClick={() => archive.mutate(!archived)}
          size="icon"
          title={archived ? "Restore" : "Archive"}
          variant="ghost"
        >
          <Icon icon={Archive02Icon} size={16} />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Rails>
          {status === "conflict" && <ConflictBanner saver={saver} />}
          <div className="px-[0.9375rem] pb-1">
            <TitleInput
              onChange={(title) => saver.edit({ title })}
              value={value.title}
            />
          </div>
          <Frame>
            <div className="p-3">
              <WritingArea
                label="Doc"
                mode={mode}
                onChange={(body) => saver.edit({ body })}
                placeholder="Start writing, or type / for headings, lists and tables"
                value={value.body}
              />
            </div>
          </Frame>
        </Rails>
      </div>
    </div>
  );
};

export const DocPage = ({ id }: { id: string }) => {
  const query = useQuery(docQuery(id));
  if (query.data) {
    return <DocEditor doc={query.data} key={id} />;
  }
  if (query.isError) {
    return <LoadError error={query.error} retry={() => query.refetch()} />;
  }
  return (
    <div className="mx-auto max-w-2xl space-y-4 px-8 py-24">
      <Skeleton className="h-8 w-2/5" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
    </div>
  );
};
