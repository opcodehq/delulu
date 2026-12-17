"use client";

import { Button } from "@delulu/design-system/components/ui/button";
import { useLayoutEffect, useRef, useState } from "react";
import { downloadCsv } from "@/shared/download-csv";
import { collectReportCsv } from "./report-export";

const failures = {
  repeated:
    "The provider repeated results. No file was saved. Run the report again.",
  limit:
    "This report is too large to download. Choose a shorter date range or export individual batches.",
  failed:
    "Couldn’t download the full report. Refresh the account list and try again.",
};

export function FullReportDownload({
  read,
  filename,
}: {
  read: Parameters<typeof collectReportCsv>[0];
  filename: string;
}) {
  const current = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useLayoutEffect(
    () => () => {
      current.current?.abort();
      current.current = null;
    },
    []
  );
  async function start() {
    if (current.current) {
      return;
    }
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const result = await collectReportCsv(read, controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      if (result.status === "ready") {
        downloadCsv(filename, result.file);
        setMessage(
          "Download started for " +
            result.count +
            (result.count === 1 ? " row." : " rows.")
        );
      } else if (result.status === "empty") {
        setMessage("The refreshed report has no rows.");
      } else {
        setError(failures[result.status]);
      }
    } catch {
      if (!controller.signal.aborted) {
        setError(failures.failed);
      }
    } finally {
      if (current.current === controller) {
        current.current = null;
        setBusy(false);
      }
    }
  }
  function cancel() {
    current.current?.abort();
    current.current = null;
    setBusy(false);
    setMessage("Download canceled.");
  }
  return (
    <div className="space-y-2">
      <Button
        className="min-h-11"
        onClick={busy ? cancel : start}
        variant="outline"
      >
        {busy ? "Cancel download" : "Download full report (CSV)"}
      </Button>
      <p className="text-muted-foreground text-sm">
        Fetches every batch again. Results may have changed since you ran the
        report.
      </p>
      {message && <output className="block text-sm">{message}</output>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
