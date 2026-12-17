import {
  advertisingCsv,
  type GoogleAdMetrics,
  type MetaAdReport,
} from "@delulu/client";
import { createReportHistory } from "./report-history";

type ReadPage = (
  cursor: string | undefined,
  signal: AbortSignal
) => Promise<GoogleAdMetrics | MetaAdReport>;

// Keep only encoded batches. Never offer a partial download on interruption.
export async function collectReportCsv(read: ReadPage, signal: AbortSignal) {
  const accept = createReportHistory();
  const parts: Blob[] = [];
  let bytes = 0;
  let cursor: string | undefined;
  for (let i = 0; i < 100; i++) {
    signal.throwIfAborted();
    const page = await read(cursor, signal);
    signal.throwIfAborted();
    const summary = accept(page);
    if (!summary) {
      return { status: "repeated" } as const;
    }
    if (summary.count > 100_000) {
      return { status: "limit" } as const;
    }
    if (page.rows.length) {
      const chunk = new Blob([
        advertisingCsv(page, { header: parts.length === 0 }),
      ]);
      bytes += chunk.size;
      if (bytes > 32 * 1024 * 1024) {
        return { status: "limit" } as const;
      }
      parts.push(chunk);
    }
    if (page.nextCursor === null) {
      return parts.length
        ? ({
            status: "ready",
            file: new Blob(parts),
            count: summary.count,
          } as const)
        : ({ status: "empty" } as const);
    }
    cursor = page.nextCursor;
  }
  return { status: "limit" } as const;
}
