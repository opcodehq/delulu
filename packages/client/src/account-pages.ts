interface OffsetPage<T> {
  readonly data: readonly T[];
  readonly total: number;
  readonly offset: number;
}

// Validate an entire batch before exposing any of its rows to the caller.
export function validOffsetPage<T extends { readonly id: string }>(
  page: OffsetPage<T>,
  seen: { readonly size: number; has(id: string): boolean },
  total: number | undefined,
  limit: number
) {
  const offset = seen.size;
  if (
    !Array.isArray(page?.data) ||
    page.data.length > limit ||
    page.offset !== offset ||
    !Number.isSafeInteger(page.total) ||
    (total !== undefined && page.total !== total) ||
    offset + page.data.length > page.total ||
    (!page.data.length && offset < page.total)
  ) {
    return false;
  }
  const ids = new Set<string>();
  for (const item of page.data) {
    if (
      typeof item?.id !== "string" ||
      !item.id ||
      seen.has(item.id) ||
      ids.has(item.id)
    ) {
      return false;
    }
    ids.add(item.id);
  }
  return true;
}

const changed = () =>
  new Error("Account list changed during pagination. Retry the request.");

// Keep each traversal local to one request, including retries after a failed page.
export function accountPages<T extends { readonly id: string }>() {
  const accounts = new Map<string, T>();
  let total: number | undefined;
  return {
    accounts,
    query: () => ({
      limit: 100,
      ...(accounts.size ? { offset: accounts.size } : {}),
    }),
    get complete() {
      return accounts.size === total;
    },
    append(page: OffsetPage<T>) {
      if (!validOffsetPage(page, accounts, total, 100)) {
        return changed();
      }
      total ??= page.total;
      for (const item of page.data) {
        accounts.set(item.id, item);
      }
    },
  };
}

// Broad selectors, such as "linkedin", require every page to detect ambiguity.
// Exact IDs can stop once the last requested account has been found.
export async function resolveWorkspaceAccounts<
  T extends { readonly id: string },
>(
  read: (query: { limit: number; offset?: number }) => Promise<OffsetPage<T>>,
  ids?: readonly string[]
): Promise<T[]> {
  const remaining = ids ? new Set(ids) : undefined;
  const pages = accountPages<T>();
  while (!pages.complete && (remaining === undefined || remaining.size > 0)) {
    const page = await read(pages.query());
    const error = pages.append(page);
    if (error) {
      throw error;
    }
    if (remaining) {
      for (const item of page.data) {
        remaining.delete(item.id);
      }
    }
  }
  const { accounts } = pages;
  if (!ids) {
    return [...accounts.values()];
  }
  return ids.map((id) => {
    const account = accounts.get(id);
    if (!account) {
      throw new Error(`Connection ${id} was not found in the workspace`);
    }
    return account;
  });
}
