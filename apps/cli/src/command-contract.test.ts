import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { decode } from "@toon-format/toon";
import { describe, expect, it } from "vitest";

const entrypoint = resolve(import.meta.dirname, "../dist/index.js");
const commands = [
  "login",
  "logout",
  "workspace",
  "accounts",
  "article",
  "channel",
  "pinterest-destinations",
  "tiktok-creator",
  "youtube-categories",
  "insights",
  "webhooks",
  "automations",
  "automation",
  "connect",
  "disconnect",
  "subscribe",
  "usage",
  "post",
  "posts",
  "show",
  "edit",
  "publish",
  "retry",
  "delete",
  "upload",
  "reviews",
  "review",
  "integrate",
] as const;

const invokeHelp = (mode: "--toon" | "--json" | "--pretty", command: string) =>
  spawnSync(process.execPath, [entrypoint, mode, "help", command], {
    encoding: "utf8",
    timeout: 5000,
    env: {
      ...process.env,
      DELULU_TELEMETRY_DISABLED: "1",
      NO_COLOR: "1",
    },
  });

describe("public command output contract", () => {
  it.each(commands)("emits decodable TOON help for %s", (command) => {
    const result = invokeHelp("--toon", command);
    expect(result.status, result.stderr).toBe(0);
    expect(decode(result.stdout)).toMatchObject({
      schema: "delulu.cli/v1",
      status: "ok",
      message: `Help for ${command}`,
      data: {
        resultFields: ["status", "message", "summary", "data", "next"],
      },
    });
  });

  it("keeps JSON and pretty help aligned", () => {
    const json = invokeHelp("--json", "post");
    const pretty = invokeHelp("--pretty", "post");
    expect(json.status, json.stderr).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({
      schema: "delulu.cli/v1",
      status: "ok",
      message: "Help for post",
    });
    expect(pretty.status, pretty.stderr).toBe(0);
    expect(pretty.stdout).toContain("status: ok");
    expect(pretty.stdout).not.toContain("\u001b[");
  });

  it("documents Instagram Trial Reel posting options", () => {
    const result = invokeHelp("--json", "post");
    expect(result.status, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.data.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ flags: "--story" }),
        expect.objectContaining({ flags: "--trial-reel" }),
        expect.objectContaining({
          flags: "--graduation-strategy <strategy>",
        }),
      ])
    );
  });
});
