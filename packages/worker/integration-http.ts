import http from "node:http";
import https from "node:https";
import { afterEach, beforeEach, vi } from "vitest";

// PostgreSQL uses its own socket. All provider HTTP must come from fixtures,
// even if the publisher catches a transport failure for an optional lookup.
const unexpected = vi.fn((): never => {
  throw new Error("Unexpected HTTP in worker integration test");
});
// The X SDK binds fetch at module evaluation, before beforeEach runs.
// Keep that binding behind the guard even when a test restores globals.
const nativeFetch = globalThis.fetch;
const fixtureFetch: typeof fetch = (...args) => {
  const active = globalThis.fetch;
  if (active === nativeFetch || active === fixtureFetch) {
    return unexpected();
  }
  return active(...args);
};
vi.stubGlobal("fetch", fixtureFetch);

beforeEach(() => {
  vi.stubGlobal("fetch", unexpected);
});
vi.spyOn(http, "request").mockImplementation(unexpected);
vi.spyOn(http, "get").mockImplementation(unexpected);
vi.spyOn(https, "request").mockImplementation(unexpected);
vi.spyOn(https, "get").mockImplementation(unexpected);
afterEach(() => {
  const attempts = unexpected.mock.calls.length;
  unexpected.mockClear();
  if (attempts) {
    throw new Error(`Blocked ${attempts} unmocked HTTP requests`);
  }
});
