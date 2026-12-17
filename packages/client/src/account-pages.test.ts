import { expect, it, vi } from "vitest";
import { resolveWorkspaceAccounts } from "./account-pages.js";

const first = { offset: 0, total: 3, data: [{ id: "a" }] };
it("returns exact IDs in request order and stops when they are all found", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ offset: 1, total: 3, data: [{ id: "b" }] });
  expect(await resolveWorkspaceAccounts(read, ["b", "a"])).toEqual([
    { id: "b" },
    { id: "a" },
  ]);
  expect(read.mock.calls).toEqual([
    [{ limit: 100 }],
    [{ limit: 100, offset: 1 }],
  ]);
});
it("handles an empty workspace and rejects a missing account", async () => {
  const read = vi.fn(async () => ({ offset: 0, total: 0, data: [] }));
  expect(await resolveWorkspaceAccounts(read, [])).toEqual([]);
  expect(read).not.toHaveBeenCalled();
  expect(await resolveWorkspaceAccounts(read)).toEqual([]);
  await expect(resolveWorkspaceAccounts(read, ["a"])).rejects.toThrow(
    "not found"
  );
});
it.each([
  first,
  { ...first, offset: 1 },
  { offset: 1, total: 2, data: [{ id: "b" }] },
  { offset: 1, total: 3, data: [] },
])("rejects a repeated, changing or stalled page %#", async (second) => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second);
  await expect(resolveWorkspaceAccounts(read)).rejects.toThrow(
    "changed during pagination"
  );
  expect(read).toHaveBeenCalledTimes(2);
});
