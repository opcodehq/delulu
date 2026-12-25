import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import test from "node:test";
import { createClient, DeluluApiError, operations } from "../index.js";

test("distributed operations and success statuses exactly match the bundled public contract", async () => {
	const spec = JSON.parse(
		await readFile(new URL("../openapi.json", import.meta.url), "utf8"),
	);
	const entries = Object.values(spec.paths).flatMap((path) =>
		Object.values(path),
	);
	assert.deepEqual(
		entries.map((op) => op.operationId).sort(),
		Object.keys(operations).sort(),
	);
	for (const op of entries) {
		assert.deepEqual(
			operations[op.operationId].successResponses,
			Object.fromEntries(
				Object.entries(op.responses)
					.filter(([status]) => /^2\d\d$/.test(status))
					.map(([status, response]) => [
						status,
						response.content?.["application/json"] ? "json" : "empty",
					]),
			),
		);
	}
	const visit = (value) => {
		if (!value || typeof value !== "object") return;
		if (value.$ref) {
			assert.ok(value.$ref.startsWith("#/"));
			const resolved = value.$ref
				.slice(2)
				.split("/")
				.reduce(
					(node, key) =>
						node?.[key.replaceAll("~1", "/").replaceAll("~0", "~")],
					spec,
				);
			assert.notEqual(resolved, undefined, value.$ref);
		}
		for (const child of Object.values(value)) visit(child);
	};
	visit(spec);
});

test("encodes workspace and query values and reads fresh credentials for each call", async () => {
	const calls = [];
	let version = 0;
	const client = createClient({
		baseUrl: "https://api.example.test/prefix/",
		token: () => `token-${++version}`,
		fetch: async (url, init) => {
			calls.push({ url, init });
			return Response.json({ data: [] });
		},
	});
	await client.request("posts.list", {
		params: { workspaceId: "customer/a b" },
		query: { limit: "10", status: "pending review" },
	});
	await client.request("posts.list", { params: { workspaceId: "other" } });
	assert.equal(
		calls[0].url,
		"https://api.example.test/prefix/v1/workspaces/customer%2Fa%20b/posts?limit=10&status=pending+review",
	);
	assert.deepEqual(
		calls.map((c) => c.init.headers.get("Authorization")),
		["Bearer token-1", "Bearer token-2"],
	);
	assert.ok(calls.every((c) => c.init.redirect === "manual"));
});

test("refuses a redirect without sending anything to its target", async () => {
	const seen = [];
	const server = createServer((request, response) => {
		seen.push([request.url, request.headers.authorization]);
		if (request.url === "/elsewhere") {
			response.end("{}");
			return;
		}
		response.writeHead(307, { location: "/elsewhere" }).end();
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		const api = createClient({
			baseUrl: `http://127.0.0.1:${server.address().port}`,
			token: "workspace-token",
		});
		await assert.rejects(
			api.request("media.list", { params: { workspaceId: "workspace" } }),
			(error) => error instanceof DeluluApiError && error.status === 307,
		);
		assert.deepEqual(seen, [
			["/v1/workspaces/workspace/media", "Bearer workspace-token"],
		]);
	} finally {
		server.close();
	}
});

test("rejects unknown operations, path/query overrides and credential headers before HTTP", async () => {
	let calls = 0;
	const client = createClient({
		baseUrl: "https://api.example.test",
		token: "key",
		fetch: async () => {
			calls++;
			return Response.json({ data: [] });
		},
	});
	for (const [id, input] of [
		["agentComputer.execute", { body: {} }],
		["posts.list", {}],
		["posts.list", { params: { workspaceId: "a", foreign: "override" } }],
		[
			"posts.list",
			{ params: { workspaceId: "a" }, query: { unsupported: "value" } },
		],
		[
			"posts.list",
			{
				params: { workspaceId: "a" },
				headers: { Authorization: "replacement" },
			},
		],
	])
		await assert.rejects(client.request(id, input));
	assert.equal(calls, 0);
});

test("serializes a write exactly once and exposes an abortable request signal", async () => {
	let request;
	const client = createClient({
		baseUrl: "https://api.example.test",
		token: "key",
		fetch: async (url, init) => {
			request = { url, init };
			return Response.json({ id: "article" });
		},
	});
	const body = {
		content: { title: "Launch", document: { version: 1, blocks: [] } },
		idempotencyKey: "12345678-1234-4234-8234-123456789abc",
	};
	await client.request("articles.create", {
		params: { workspaceId: "a" },
		body,
	});
	assert.equal(request.init.method, "POST");
	assert.deepEqual(JSON.parse(request.init.body), body);
	assert.ok(request.init.signal instanceof AbortSignal);
	assert.equal(new URL(request.url).search, "");
});

test("preserves failure status and request metadata without retrying", async () => {
	let calls = 0;
	const client = createClient({
		baseUrl: "https://api.example.test",
		token: "key",
		fetch: async () => {
			calls++;
			return Response.json(
				{ error: { code: "ForbiddenError", message: "Permission denied" } },
				{
					status: 403,
					headers: { "x-request-id": "request-1", "retry-after": "3" },
				},
			);
		},
	});
	await assert.rejects(
		client.request("posts.list", { params: { workspaceId: "a" } }),
		(error) => {
			assert.ok(error instanceof DeluluApiError);
			assert.equal(error.status, 403);
			assert.equal(error.requestId, "request-1");
			assert.equal(error.retryAfter, "3");
			return true;
		},
	);
	assert.equal(calls, 1);
});
