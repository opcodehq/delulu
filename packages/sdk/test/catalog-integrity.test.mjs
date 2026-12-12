import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createClient, operations } from "../index.js";

test("inspection cannot alter routes used by another client", async () => {
	const calls = [];
	const options = {
		baseUrl: "https://api.example.test",
		token: "fixture-key",
		fetch: async (url) => {
			calls.push(url);
			return Response.json({ data: [] });
		},
	};
	const first = createClient(options);
	const second = createClient(options);
	await first.request("posts.list", { params: { workspaceId: "workspace" } });
	try {
		operations["posts.list"].path = "/changed/{workspaceId}";
	} catch (error) {
		assert.ok(error instanceof TypeError);
	}
	await second.request("posts.list", { params: { workspaceId: "workspace" } });
	assert.deepEqual(calls, [
		"https://api.example.test/v1/workspaces/workspace/posts",
		"https://api.example.test/v1/workspaces/workspace/posts",
	]);
	assert.ok(Object.isFrozen(operations));
	for (const operation of Object.values(operations)) {
		assert.ok(Object.isFrozen(operation));
		for (const key of [
			"pathParams",
			"queryParams",
			"headerParams",
			"successResponses",
		])
			assert.ok(Object.isFrozen(operation[key]), key);
	}
});

test("direct upload reservations require an integer byte count within the service limit", () => {
	const spec = JSON.parse(
		readFileSync(new URL("../openapi.json", import.meta.url), "utf8"),
	);
	const upload =
		spec.paths["/v1/workspaces/{workspaceId}/media/uploads"].post.requestBody
			.content["application/json"].schema.items;
	assert.ok(upload.required.includes("sizeBytes"));
	assert.deepEqual(upload.properties.sizeBytes, {
		type: "integer",
		minimum: 0,
		maximum: 262144000,
	});
});
