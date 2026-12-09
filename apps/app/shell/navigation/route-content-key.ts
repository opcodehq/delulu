/** Agency administration belongs to the account, independently of selection. */
export const isAgencyRoute = (pathname: string) =>
  pathname === "/agency" || pathname.startsWith("/agency/");

export const routeContentKey = (
  workspaceId: string | null,
  pathname: string
) => (isAgencyRoute(pathname) ? pathname : `${workspaceId}:${pathname}`);
