import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { createClient, uploadMedia } from "../index.js";

test("upload uses a separate credential-free PUT, checkpoints before bytes and reconciles only its own receipt", async (t) => {
	const calls = [];
	const payload = new Blob(["☀"], { type: "image/png" });
	let putStatus = 200;
	let override = {};
	let receipt = {};
	const server = createServer(async (req, res) => {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = Buffer.concat(chunks).toString();
		calls.push({
			url: req.url,
			method: req.method,
			headers: req.headers,
			body,
		});
		if (req.method === "PUT") {
			res.writeHead(putStatus, { location: "/leak" }).end();
			return;
		}
		res.setHeader("content-type", "application/json");
		res.end(
			JSON.stringify([
				req.url.endsWith("/uploads")
					? {
							mediaId: "m1",
							bucketKey: "ws/m1.png",
							uploadUrl: origin + "/stage?sig=a%2Bb",
							uploadHeaders: {
								"content-type": "image/png",
								"content-length": "3",
								"if-none-match": "*",
							},
							...override,
						}
					: {
							id: "m1",
							bucketKey: "ws/m1.png",
							sizeBytes: "3",
							status: "ready",
							...receipt,
						},
			]),
		);
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const origin = "http://127.0.0.1:" + server.address().port;
	const client = createClient({ baseUrl: origin, token: "fixture" });
	const input = {
		workspaceId: "ws",
		filename: "cover.png",
		file: payload,
		storageOrigin: origin,
		altText: "Sun",
		onReserved: async (id) => {
			assert.equal(id, "m1");
			await Promise.resolve();
			calls.push("reserved");
		},
	};
	assert.equal((await uploadMedia(client, input)).id, "m1");
	assert.equal(calls[0].headers.authorization, "Bearer fixture");
	assert.deepEqual(JSON.parse(calls[0].body), [
		{
			filename: "cover.png",
			contentType: "image/png",
			sizeBytes: 3,
			altText: "Sun",
		},
	]);
	assert.equal(calls[1], "reserved");
	const put = calls[2];
	assert.equal(put.method, "PUT");
	assert.equal(put.url, "/stage?sig=a%2Bb");
	assert.equal(put.headers.authorization, undefined);
	assert.equal(put.headers["if-none-match"], "*");
	assert.equal(put.headers["content-length"], "3");
	assert.equal(put.headers["content-type"], "image/png");
	assert.equal(put.body, "☀");
	assert.equal(calls[3].headers.authorization, "Bearer fixture");
	assert.deepEqual(JSON.parse(calls[3].body), [{ mediaId: "m1" }]);
	calls.length = 0;
	const controller = new AbortController();
	await assert.rejects(
		uploadMedia(client, {
			...input,
			signal: controller.signal,
			onReserved: () => controller.abort(),
		}),
		{ name: "AbortError" },
	);
	assert.equal(calls.length, 1);
	for (const bad of [
		{ uploadUrl: origin + "@example.test/secret" },
		{ uploadUrl: "https://other.test/secret" },
		{ uploadHeaders: { authorization: "secret" } },
		{
			uploadHeaders: {
				"content-length": "4",
				"content-type": "image/png",
				"if-none-match": "*",
			},
		},
	]) {
		override = bad;
		calls.length = 0;
		await assert.rejects(uploadMedia(client, input), /ticket/);
		assert.equal(calls.length, 1);
	}
	override = {};
	calls.length = 0;
	await assert.rejects(
		uploadMedia(client, {
			...input,
			onReserved: () => {
				throw new Error("disk full");
			},
		}),
		/disk full/,
	);
	assert.equal(calls.length, 1);
	for (const status of [307, 412, 500]) {
		calls.length = 0;
		putStatus = status;
		await assert.rejects(
			uploadMedia(client, input),
			(err) => !err.message.includes("sig="),
		);
		assert.equal(calls.length, 3);
	}
	putStatus = 200;
	for (const bad of [
		{ id: "other" },
		{ status: "pending" },
		{ bucketKey: "other" },
		{ sizeBytes: "9" },
	]) {
		receipt = bad;
		await assert.rejects(uploadMedia(client, input), /receipt/);
	}
});
