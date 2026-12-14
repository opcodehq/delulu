// @vitest-environment node
import type { MetaAdReport } from "@delulu/client";
import { expect, it, vi } from "vitest";
import { collectReportCsv } from "./report-export";

function batch(id: string | null, nextCursor: string | null): MetaAdReport {
  return {
    accountId: "act_42",
    currency: "USD",
    timeZone: "UTC",
    level: "campaign",
    since: "2026-01-01",
    until: "2026-01-02",
    fetchedAt: "2026-01-03T00:00:00Z",
    rows: id
      ? [
          {
            id,
            name: "=Launch",
            campaignId: id,
            adSetId: null,
            spend: "0.00",
            clicks: null,
            impressions: "0",
            attributionSetting: null,
            actions: null,
          },
        ]
      : [],
    nextCursor,
  };
}

const signal = new AbortController().signal;

it("follows empty pages and writes a single header without the cursor", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(batch(null, "first"))
    .mockResolvedValueOnce(batch("11", "private"))
    .mockResolvedValueOnce(batch("12", null));
  const result = await collectReportCsv(read, signal);
  expect(read.mock.calls).toEqual([
    [undefined, signal],
    ["first", signal],
    ["private", signal],
  ]);
  expect(result.status).toBe("ready");
  if (result.status === "ready") {
    const csv = await result.file.text();
    expect(csv.trimEnd().split("\r\n")).toHaveLength(3);
    expect(csv).toContain("11,'=Launch,11");
    expect(csv).toContain("12,'=Launch,12");
    expect(csv).not.toContain("private");
  }
});

it("discards incomplete exports on a repeated cursor, duplicate row or failed read", async () => {
  for (const last of [batch(null, "again"), batch("11", null)]) {
    const read = vi
      .fn()
      .mockResolvedValueOnce(batch("11", "again"))
      .mockResolvedValueOnce(last);
    expect(await collectReportCsv(read, signal)).toEqual({
      status: "repeated",
    });
    expect(read).toHaveBeenCalledTimes(2);
  }
  const interrupted = vi
    .fn()
    .mockResolvedValueOnce(batch("11", "again"))
    .mockRejectedValueOnce(new Error("expired"));
  await expect(collectReportCsv(interrupted, signal)).rejects.toThrow(
    "expired"
  );
  expect(await collectReportCsv(async () => batch(null, null), signal)).toEqual(
    { status: "empty" }
  );
});

it("stops after cancellation even if the in-flight read returns the last page", async () => {
  const controller = new AbortController();
  const read = vi.fn(async () => {
    controller.abort();
    return batch("11", null);
  });
  await expect(collectReportCsv(read, controller.signal)).rejects.toMatchObject(
    { name: "AbortError" }
  );
  expect(read).toHaveBeenCalledTimes(1);
});

it("caps a provider that returns endless new cursors", async () => {
  let calls = 0;
  const result = await collectReportCsv(
    async () => batch(null, String(++calls)),
    signal
  );
  expect(result).toEqual({ status: "limit" });
  expect(calls).toBe(100);
});

it("rejects oversized downloads before another page or a partial file", async () => {
  const item = batch("11", "more");
  const row = item.rows[0]!;
  const sizeLimited = vi.fn(async () => ({
    ...item,
    rows: [{ ...row, name: "界".repeat(12 * 1024 * 1024) }],
  }));
  expect(await collectReportCsv(sizeLimited, signal)).toEqual({
    status: "limit",
  });
  expect(sizeLimited).toHaveBeenCalledTimes(1);
  let start = 0;
  const rowsLimited = vi.fn(async () => {
    const rows = Array.from({ length: 10_000 }, () => ({
      ...row,
      id: String(++start),
    }));
    return { ...item, rows, nextCursor: String(start) };
  });
  expect(await collectReportCsv(rowsLimited, signal)).toEqual({
    status: "limit",
  });
  expect(rowsLimited).toHaveBeenCalledTimes(11);
});
