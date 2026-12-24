/** Session tokens for the Delulu stand-in. Nothing outside tests accepts them. */
export const CLERK_ISSUER = "https://clerk.delulu.test";

export const people = {
  /** Owns Studio and edits Side project. */
  maya: { id: "user_maya0000", name: "Maya", email: "maya@delulu.test" },
  /** Edits Studio. */
  theo: { id: "user_theo0000", name: "Theo", email: "theo@delulu.test" },
  /** Can only read Studio. */
  vera: { id: "user_vera0000", name: "Vera", email: "vera@delulu.test" },
  /** Has a workspace of their own and nothing to do with Studio. */
  noor: { id: "user_noor0000", name: "Noor", email: "noor@delulu.test" },
} as const;
export type Person = keyof typeof people;

export const studio = "workspace_test0000";
export const sideProject = "workspace_side0000";
export const elsewhere = "workspace_noor0000";

const encode = (value: object) =>
  btoa(JSON.stringify(value))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

export const sessionToken = (
  person: Person,
  claims: { iss?: string; exp?: number } = {},
  signature = "signed"
) =>
  [
    encode({ alg: "RS256" }),
    encode({
      iss: CLERK_ISSUER,
      sub: person,
      exp: Math.floor(Date.now() / 1000) + 3600,
      // Keeps each token apart, so no test meets another's cached answer.
      jti: crypto.randomUUID(),
      ...claims,
    }),
    signature,
  ].join(".");
