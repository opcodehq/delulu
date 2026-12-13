import http from "node:http";
import https from "node:https";
import { afterEach, beforeEach, vi } from "vitest";

// PostgreSQL uses its own socket. All provider HTTP must come from fixtures,
// even if the publisher catches a transport failure for an optional lookup.
const unexpected = vi.fn((): never => {
  throw new Error("Unexpected HTTP in worker integration test");
});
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
