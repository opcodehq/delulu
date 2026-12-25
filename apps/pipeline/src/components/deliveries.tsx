import { Button } from "@delulu/design-system/components/ui/button";
import { Icon } from "@delulu/design-system/providers/icon";
import { ArrowUpRight01Icon } from "@delulu/icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import {
  type Delivery,
  isSettled,
  type PostStatus,
} from "../../shared/delulu.ts";
import { api, errorMessage } from "../lib/api.ts";
import {
  contentQuery,
  deliveriesQuery,
  queryClient,
  refreshLists,
} from "../lib/queries.ts";
import { useSession } from "../lib/session.tsx";
import { fullTime } from "../lib/time.ts";
import { Confirm } from "./confirm.tsx";
import { AnyPlatformIcon } from "./marks.tsx";
import { Frame } from "./page.tsx";

const statusText: Record<PostStatus, string> = {
  draft: "Draft in Delulu",
  pending_review: "Waiting for approval in Delulu",
  changes_requested: "Changes requested in Delulu",
  scheduled: "Scheduled",
  publishing: "Publishing",
  published: "Posted",
  partially_failed: "Posted to some accounts",
  failed: "Failed to post",
};

const heading = (delivery: Delivery) => {
  if (delivery.state === "unconfirmed") {
    return "Not confirmed";
  }
  if (delivery.state === "rejected" || !delivery.postStatus) {
    return "Delulu did not accept this";
  }
  return delivery.postStatus === "scheduled" && delivery.scheduledAt
    ? `Scheduled for ${fullTime(delivery.scheduledAt)}`
    : statusText[delivery.postStatus];
};

export const refreshDeliveries = (contentId: string) => {
  queryClient.invalidateQueries({
    queryKey: deliveriesQuery(contentId).queryKey,
  });
  queryClient.invalidateQueries({ queryKey: contentQuery(contentId).queryKey });
  refreshLists();
};

const PUBLISHING_POLL = 5000;

const DeliveryRow = ({ delivery }: { delivery: Delivery }) => {
  const { id, contentId, state, postStatus } = delivery;
  const settled = isSettled(delivery);
  // Catch up once on opening, and closely follow a post that is going out now.
  useQuery({
    queryKey: ["delivery", id],
    queryFn: async () => {
      const next = await api.post<Delivery>(`/deliveries/${id}/refresh`);
      // Times, links and errors can change while the status does not.
      queryClient.setQueryData(deliveriesQuery(contentId).queryKey, (list) =>
        list?.map((item) => (item.id === id ? next : item))
      );
      if (next.postStatus !== postStatus) {
        refreshDeliveries(contentId);
      }
      return next;
    },
    enabled: !settled,
    retry: false,
    refetchInterval: postStatus === "publishing" ? PUBLISHING_POLL : false,
  });
  const { user } = useSession();
  const mine = delivery.sentBy.userId === user.id;
  const [dismissing, setDismissing] = useState(false);
  const check = useMutation({
    mutationFn: () => api.post<Delivery>(`/deliveries/${id}/refresh`),
    onSuccess: (result) => {
      refreshDeliveries(contentId);
      if (result.state === "unconfirmed") {
        toast.error("Still not confirmed. Try again in a moment.");
      }
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const dismiss = useMutation({
    mutationFn: () => api.delete(`/deliveries/${id}?acceptDuplicate=true`),
    onSuccess: () => refreshDeliveries(contentId),
    onError: (error) => toast.error(errorMessage(error)),
  });

  return (
    <li className="space-y-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1 font-medium">{heading(delivery)}</span>
        {delivery.postUrl && (
          <Button asChild variant="ghost">
            <a href={delivery.postUrl} rel="noreferrer" target="_blank">
              Open in Delulu
              <Icon icon={ArrowUpRight01Icon} size={14} />
            </a>
          </Button>
        )}
      </div>
      {delivery.error && (
        <p className="text-muted-foreground">{delivery.error}</p>
      )}
      {state === "unconfirmed" && !mine && (
        <p className="text-muted-foreground">
          Only {delivery.sentBy.name} can check it, because checking may post
          it.
        </p>
      )}
      {(state === "unconfirmed" || state === "rejected") && (
        <div className="flex flex-wrap gap-2">
          {state === "unconfirmed" && mine && (
            <Button disabled={check.isPending} onClick={() => check.mutate()}>
              Check again
            </Button>
          )}
          <Button
            disabled={dismiss.isPending}
            onClick={() =>
              state === "unconfirmed" ? setDismissing(true) : dismiss.mutate()
            }
            variant="outline"
          >
            Dismiss
          </Button>
        </div>
      )}
      <Confirm
        action="Dismiss anyway"
        description="It may already be posted. Look in Delulu first, because posting again could publish it twice."
        onClose={() => setDismissing(false)}
        onConfirm={() => dismiss.mutate()}
        open={dismissing}
        title="Stop tracking this post?"
      />
      {delivery.targets.map((target, index) => (
        <div
          className="flex items-center gap-2 text-muted-foreground"
          key={`${target.platform}-${index}`}
        >
          <AnyPlatformIcon platform={target.platform} />
          <span className="truncate">{target.name}</span>
          {target.error && (
            <span className="truncate text-destructive dark:text-red-400">
              {target.error}
            </span>
          )}
          {target.url && (
            <a
              className="ml-auto flex items-center gap-1 text-foreground underline-offset-4 hover:underline"
              href={target.url}
              rel="noreferrer"
              target="_blank"
            >
              View post
              <Icon icon={ArrowUpRight01Icon} size={14} />
            </a>
          )}
        </div>
      ))}
    </li>
  );
};

export const Deliveries = ({ contentId }: { contentId: string }) => {
  const { data } = useQuery(deliveriesQuery(contentId));
  if (!data?.length) {
    return null;
  }
  return (
    <Frame header={<h2 className="font-medium">Delulu</h2>}>
      <ul className="divide-y" data-testid="deliveries">
        {data.map((delivery) => (
          <DeliveryRow delivery={delivery} key={delivery.id} />
        ))}
      </ul>
    </Frame>
  );
};
