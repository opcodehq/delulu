// Strip authorization parameters before any network request or replay on reload.
export function takeAdvertisingCallback() {
  const query = new URLSearchParams(window.location.search);
  const callback = ["code", "error", "state"].some((name) => query.has(name));
  if (callback) {
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname
    );
  }
  return callback ? query : undefined;
}
