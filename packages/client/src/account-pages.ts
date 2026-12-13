interface AccountPage<T> {
  readonly data: readonly T[];
  readonly total: number;
  readonly offset: number;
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
  const accounts = new Map<string, T>();
  let total: number | undefined;
  while (remaining === undefined || remaining.size > 0) {
    const offset = accounts.size;
    const page = await read({ limit: 100, ...(offset ? { offset } : {}) });
    total ??= page.total;
    if (
      page.offset !== offset ||
      page.total !== total ||
      !Number.isSafeInteger(total) ||
      offset + page.data.length > total ||
      (!page.data.length && offset < total)
    ) {
      throw new Error(
        "Account list changed during pagination. Retry the request."
      );
    }
    for (const item of page.data) {
      if (accounts.has(item.id)) {
        throw new Error(
          "Account list changed during pagination. Retry the request."
        );
      }
      accounts.set(item.id, item);
      remaining?.delete(item.id);
    }
    if (accounts.size === total) {
      break;
    }
  }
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
