const portDigits = /^\d+$/;
/** A worktree may select a dedicated local port; outbound fixture requests stay blocked. */
export const parseFixturePort = (value = "4180"): number => {
  if (!portDigits.test(value)) {
    throw new Error("DELULU_BROWSER_PORT must be a numeric local TCP port");
  }
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65_535) {
    throw new Error("DELULU_BROWSER_PORT must be between 1024 and 65535");
  }
  return port;
};

export const fixturePort = parseFixturePort(process.env.DELULU_BROWSER_PORT);
export const fixtureOrigin = `http://127.0.0.1:${fixturePort}`;
