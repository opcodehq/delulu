"use client";

import {
  type createGoogleAdsClient,
  type createMetaConsentClient,
  type GoogleConversionStatusRecord,
  type MetaConversionStatusRecord,
  type MetaPixelLinkRecord,
  runEffect,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useState } from "react";

type Receipt = GoogleConversionStatusRecord | MetaConversionStatusRecord;
type Destination =
  | {
      provider: "Google Ads";
      client: ReturnType<typeof createGoogleAdsClient>;
      selection: Pick<
        GoogleConversionStatusRecord,
        "customerId" | "grantId" | "actionId"
      >;
    }
  | {
      provider: "Meta";
      client: ReturnType<typeof createMetaConsentClient>;
      selection: MetaPixelLinkRecord;
    };
interface History {
  events: readonly Receipt[];
  nextCursor: string | null;
}

const phases: Record<Receipt["phase"], string> = {
  validated: "Validated",
  expired: "Validation expired",
  sending: "Sending",
  rejected: "Rejected",
  uncertain: "Delivery unconfirmed",
  accepted: "Accepted",
  processing: "Processing",
  succeeded: "Processed",
  failed: "Processing failed",
  partial: "Partially processed",
};
const diagnostics: Record<
  GoogleConversionStatusRecord["errors"][number],
  string
> = {
  invalid_click: "Invalid click identifier",
  duplicate: "Duplicate event",
  consent: "Consent issue",
  too_old: "Event outside the upload window",
  other: "Other processing issue",
};

function matches(destination: Destination, event: Receipt) {
  if (event.grantId !== destination.selection.grantId) {
    return false;
  }
  if (destination.provider === "Meta") {
    const { accountId, pixelId, pixelRevision } = destination.selection;
    return (
      "pixelId" in event &&
      event.accountId === accountId &&
      event.pixelId === pixelId &&
      event.pixelRevision === pixelRevision
    );
  }
  return (
    "actionId" in event &&
    event.customerId === destination.selection.customerId &&
    event.actionId === destination.selection.actionId
  );
}

export function ConversionDelivery({
  destination,
  workspaceId,
}: {
  destination: Destination;
  workspaceId: string;
}) {
  const params = { workspaceId };
  const [page, setPage] = useState<History>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function review(
    request:
      | { cursor?: string; eventId?: never }
      | { eventId: string; cursor?: never } = {}
  ) {
    if (busy) {
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      if (request.eventId && page) {
        const eventId = request.eventId;
        const result =
          destination.provider === "Meta"
            ? await runEffect(
                destination.client.metaConversionStatus({
                  params,
                  payload: { ...destination.selection, eventId },
                })
              )
            : await runEffect(
                destination.client.googleConversionStatus({
                  params,
                  payload: { ...destination.selection, eventId },
                })
              );
        if (!matches(destination, result) || result.eventId !== eventId) {
          throw new Error("Unexpected delivery receipt");
        }
        setPage({
          ...page,
          events: page.events.map((event) =>
            event.eventId === eventId ? result : event
          ),
        });
        return;
      }
      const cursor = request.cursor ? { cursor: request.cursor } : {};
      const history =
        destination.provider === "Meta"
          ? await runEffect(
              destination.client.metaConversionHistory({
                params,
                payload: { ...destination.selection, ...cursor },
              })
            )
          : await runEffect(
              destination.client.googleConversionHistory({
                params,
                payload: { ...destination.selection, ...cursor },
              })
            );
      if (
        !history.events.every((event) => matches(destination, event)) ||
        new Set(history.events.map((event) => event.eventId)).size !==
          history.events.length ||
        history.nextCursor === request.cursor
      ) {
        throw new Error("Unexpected delivery history");
      }
      setPage(history);
    } catch {
      setPage(undefined);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Conversion delivery" className="space-y-3 pt-2">
      <Button
        className="min-h-11"
        disabled={busy}
        onClick={() => review()}
        variant="outline"
      >
        {page ? "Refresh delivery history" : "View delivery history"}
      </Button>
      {busy && <output className="block">Checking delivery…</output>}
      {failed && (
        <p role="alert">
          Couldn’t verify delivery. Reload the history to try again.
        </p>
      )}
      {page && (
        <>
          <p className="text-muted-foreground text-sm">
            Delivery receipts do not establish attribution. Check the campaign
            report for credited conversions.
          </p>
          {!page.events.length && <p>No delivery events on this page.</p>}
          <ul className="space-y-3">
            {page.events.map((event) => (
              <li
                className="space-y-1 border-t pt-3 text-sm"
                key={event.eventId}
              >
                {"eventName" in event && (
                  <p>
                    {event.test ? "Test event · " : "Live event · "}
                    {event.eventName}
                  </p>
                )}
                <p className="break-all font-mono">{event.eventId}</p>
                <p className="font-medium">{phases[event.phase]}</p>
                <p>Delivery attempts · {event.attempts}</p>
                {"validatedAt" in event && (
                  <p>
                    Validated {new Date(event.validatedAt).toLocaleString()}
                  </p>
                )}
                {event.submittedAt && (
                  <p>
                    Submitted {new Date(event.submittedAt).toLocaleString()}
                  </p>
                )}
                {event.phase === "uncertain" && (
                  <p>
                    Do not resend. Check the event ID with{" "}
                    {destination.provider} first.
                  </p>
                )}
                {"errors" in event && (
                  <>
                    {event.warnings && <p>Google reported warnings</p>}
                    {[...new Set(event.errors)].map((error) => (
                      <p key={error}>{diagnostics[error]}</p>
                    ))}
                  </>
                )}
                <Button
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => review({ eventId: event.eventId })}
                  variant="outline"
                >
                  Check delivery
                </Button>
              </li>
            ))}
          </ul>
          {page.nextCursor && (
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={() => review({ cursor: page.nextCursor ?? undefined })}
              variant="outline"
            >
              Older events
            </Button>
          )}
        </>
      )}
    </section>
  );
}
