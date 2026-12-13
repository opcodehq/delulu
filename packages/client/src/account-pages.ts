interface AccountPage<T> {
  readonly data: readonly T[];
  readonly total: number;
  readonly offset: number;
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
    append(page: AccountPage<T>) {
      const offset = accounts.size;
      if (!Array.isArray(page?.data) || page.data.length > 100) {
        return changed();
      }
      total ??= page.total;
      if (
        page.offset !== offset ||
        page.total !== total ||
        !Number.isSafeInteger(total) ||
        offset + page.data.length > total ||
        (!page.data.length && offset < total)
      ) {
        return changed();
      }
      for (const item of page.data) {
        if (typeof item?.id !== "string" || !item.id || accounts.has(item.id)) {
          return changed();
        }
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
  read: (query: { limit: number; offset?: number }) => Promise<AccountPage<T>>,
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
