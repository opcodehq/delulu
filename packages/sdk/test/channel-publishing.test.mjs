import assert from "node:assert/strict";
import test from "node:test";
import { createClient, operations } from "../index.js";

const params = { workspaceId: "workspace" };
const path = "/v1/workspaces/workspace";
const connections = path + "/channel-connections";
const messages = path + "/channel-messages";

test("channel publishing routes require workspace authentication", () => {
	const groups = {
		channelMessages: [
			"list",
			"create",
			"get",
			"save",
			"send",
			"edit",
			"cancel",
			"retry",
			"resolve",
		],
		channelDestinations: [
			"list",
			"connectTelegram",
			"connectSlack",
			"connectDiscord",
			"addDestination",
			"removeDestination",
			"disconnect",
		],
	};
	for (const [group, names] of Object.entries(groups)) {
		for (const name of names) {
			const operation = operations[group + "." + name];
			assert.ok(operation, group + "." + name);
			assert.equal(operation.authenticated, true);
			assert.ok(operation.path.startsWith("/v1/workspaces/{workspaceId}/"));
		}
	}
});

test("channel destinations send credentials in the body and preserve recovery IDs", async () => {
	const calls = [];
	const api = createClient({
		baseUrl: "https://fixture.invalid",
		token: "workspace-token",
		fetch: async (url, init) => {
			assert.equal(new URL(url).search, "");
			calls.push([
				init.method,
				new URL(url).pathname,
				init.headers.get("authorization"),
				JSON.parse(init.body),
				init.redirect,
			]);
			return Response.json({ id: "receipt" });
		},
	});
	const credentials = { botToken: "12345:fixture_token_for_test_only" };
	await api.request("channelDestinations.connectTelegram", {
		params,
		body: credentials,
	});
	const discordAuth = {
		webhookUrl: "https://fixture.invalid/hook/test-secret",
	};
	await api.request("channelDestinations.connectDiscord", {
		params,
		body: discordAuth,
	});
	const slackAuth = { botToken: "fixture-bot-token" };
	await api.request("channelDestinations.connectSlack", {
		params,
		body: slackAuth,
	});
	const selection = {
		expectedVersion: 3,
		destinationIds: ["one", "two"],
		scheduledAt: "2030-01-01T12:00:00Z",
		options: { silent: true },
		idempotencyKey: "release",
	};
	await api.request("channelMessages.send", {
		params: { ...params, id: "draft" },
		body: selection,
	});
	const resolution = {
		outcome: "sent",
		remoteMessageId: "1234567890123456789",
	};
	await api.request("channelMessages.resolve", {
		params: { ...params, id: "draft", deliveryId: "receipt" },
		body: resolution,
	});
	assert.deepEqual(calls, [
		[
			"POST",
			connections + "/telegram",
			"Bearer workspace-token",
			credentials,
			"manual",
		],
		[
			"POST",
			connections + "/discord",
			"Bearer workspace-token",
			discordAuth,
			"manual",
		],
		[
			"POST",
			connections + "/slack",
			"Bearer workspace-token",
			slackAuth,
			"manual",
		],
		[
			"POST",
			messages + "/draft/deliveries",
			"Bearer workspace-token",
			selection,
			"manual",
		],
		[
			"POST",
			messages + "/draft/deliveries/receipt/resolve",
			"Bearer workspace-token",
			resolution,
			"manual",
		],
	]);
});
