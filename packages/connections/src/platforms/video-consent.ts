const scopeSeparator = /[ ,]+/;
export function grantsScopes(scope: unknown, required: readonly string[]) {
  if (typeof scope !== "string") {
    return false;
  }
  const granted = new Set(scope.split(scopeSeparator));
  return required.every((permission) => granted.has(permission));
}

export function hasOfflineAccess(token: {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}) {
  return (
    typeof token.access_token === "string" &&
    token.access_token.trim().length > 0 &&
    typeof token.refresh_token === "string" &&
    token.refresh_token.trim().length > 0 &&
    Number.isSafeInteger(token.expires_in) &&
    token.expires_in > 0
  );
}
