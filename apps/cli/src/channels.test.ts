import { expect, it } from "vitest";
import { withCliApi } from "./cli-fixture.js";

it("keeps the bot token out of output and passes exact channel selections and receipts", async () => {
  const botToken = "12345:private_fixture_token_for_tests";
  const scheduledAt = "2030-08-10T15:00:00Z";
  const content = { text: "Release", format: "plain_text", media: [] };
  const selection = {
    expectedVersion: 2,
    scheduledAt,
    options: { silent: true },
    idempotencyKey: "stable",
    destinationIds: ["site"],
  };
  const receipt = {
    id: "delivery",
    messageId: "draft",
    destinationId: "site",
    revisionId: "rev",
    revisionNumber: 2,
    operation: "send",
    sendDeliveryId: null,
    options: selection.options,
    status: "queued",
    scheduledAt,
    remoteMessageIds: [],
    remoteUrl: null,
    error: null,
    updatedAt: scheduledAt,
  };
  const deliveries = "/v1/workspaces/ws/channel-messages/draft/deliveries";
  const connections = "/v1/workspaces/ws/channel-connections";
  const tokenPath = connections + "/telegram";
  const bodies: unknown[] = [];
  await withCliApi(
    async (req, res) => {
      let body = "";
      for await (const part of req) {
        body += part;
      }
      bodies.push([req.method, req.url, body ? JSON.parse(body) : null]);
      res.setHeader("content-type", "application/json");
      if (req.url === tokenPath) {
        res.end(
          JSON.stringify({
            id: "bot",
            workspaceId: "ws",
            provider: "telegram",
            name: "Launch",
            connectedAt: scheduledAt,
          })
        );
      } else if (req.url === deliveries) {
        res.end(JSON.stringify({ data: [receipt] }));
      } else if (req.url === deliveries + "/delivery/resolve") {
        res.end(
          JSON.stringify({
            ...receipt,
            status: "succeeded",
            remoteMessageIds: ["567"],
          })
        );
      } else if (req.url === "/v1/workspaces/ws/channel-messages") {
        res.end(
          JSON.stringify({
            id: "draft",
            workspaceId: "ws",
            draftVersion: 1,
            draftRevisionId: "rev",
            content,
            deliveries: [],
            createdAt: scheduledAt,
            updatedAt: scheduledAt,
          })
        );
      } else {
        res.writeHead(404).end();
      }
    },
    async (run) => {
      const invoke = async (...args: string[]) =>
        JSON.parse((await run("channel", ...args)).stdout).data;
      const connected = await run("channel", "connect", "telegram");
      expect(connected.stdout).not.toContain(botToken);
      expect(JSON.parse(connected.stdout).data.id).toBe("bot");
      expect((await invoke("create", "--file", "-")).content).toEqual(content);
      for (let i = 0; i < 2; i++) {
        expect((await invoke("send", "draft", "--file", "-")).data).toEqual([
          receipt,
        ]);
      }
      await expect(invoke("send", "invalid", "--file", "-")).rejects.toThrow();
      expect(
        (await invoke("resolve", "draft", "delivery", "--file", "-"))
          .remoteMessageIds
      ).toEqual(["567"]);
      expect(bodies).toEqual([
        ["POST", tokenPath, { botToken }],
        [
          "POST",
          "/v1/workspaces/ws/channel-messages",
          { content, idempotencyKey: "new" },
        ],
        ["POST", deliveries, selection],
        ["POST", deliveries, selection],
        [
          "POST",
          deliveries + "/delivery/resolve",
          { outcome: "sent", remoteMessageId: "567" },
        ],
      ]);
    },
    (args) =>
      JSON.stringify(
        args.includes("connect")
          ? { botToken }
          : args.includes("create")
            ? { content, idempotencyKey: "new" }
            : args.includes("resolve")
              ? { outcome: "sent", remoteMessageId: "567" }
              : args.includes("invalid")
                ? {
                    ...selection,
                    scheduledAt: undefined,
                    scheduleAt: scheduledAt,
                  }
                : selection
      )
  );
}, 20_000);

it.each([
  { provider: "slack", credentials: { botToken: "private_fixture_bot_token" } },
  {
    provider: "discord",
    credentials: { webhookUrl: "https://fixture.invalid/hook/private_token" },
  },
  {
    provider: "telegram",
    credentials: { botToken: "12345:private_fixture_token_for_tests" },
  },
])("redacts $provider credentials on a rejected connection", async ({
  provider,
  credentials,
}) => {
  const body = JSON.stringify(credentials);
  const requests: string[] = [];
  await withCliApi(
    async (req, res) => {
      let received = "";
      for await (const chunk of req) {
        received += chunk;
      }
      requests.push(req.method + " " + req.url + " " + received);
      res
        .writeHead(400, { "content-type": "application/json" })
        .end(
          JSON.stringify({ error: { code: "ValidationError", message: body } })
        );
    },
    async (run) => {
      const failure = await run("channel", "connect", provider).then(
        () => null,
        (cause: Error & { stderr: string; stdout: string }) => cause
      );
      expect(failure?.stderr).toContain("Channel connection failed");
      for (const value of Object.values(credentials)) {
        expect(
          [failure?.message, failure?.stderr, failure?.stdout].join(" ")
        ).not.toContain(value);
      }
      expect(requests).toEqual([
        "POST /v1/workspaces/ws/channel-connections/" + provider + " " + body,
      ]);
    },
    () => body
  );
});
