import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { operations } from "../operations.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const outside = await mkdtemp(path.join(tmpdir(), "delulu-sdk-consumer-"));
const run = (command, args, cwd) => {
	const result = spawnSync(command, args, { cwd, encoding: "utf8" });
	assert.equal(
		result.status,
		0,
		`${command} failed:\n${result.stdout}\n${result.stderr}`,
	);
	return result.stdout;
};
try {
	const packed = JSON.parse(
		run(
			"npm",
			["pack", "--json", "--ignore-scripts", "--pack-destination", outside],
			root,
		),
	)[0];
	for (const name of [
		"account-pages.js",
		"delivery-selection.js",
		"completion.js",
		"examples/delivery-report.mjs",
		"examples/threads-review.mjs",
		"examples/threads-review.json",
		"index.js",
		"index.d.ts",
		"operations.d.ts",
		"transport.js",
		"upload.js",
		"openapi.json",
		"LICENSE",
	]) {
		assert.ok(
			packed.files.some((file) => file.path === name),
			name,
		);
	}
	assert.ok(
		packed.files.every(
			(file) =>
				!file.path.startsWith("scripts/") && !file.path.startsWith("test/"),
		),
	);
	await writeFile(
		path.join(outside, "package.json"),
		JSON.stringify({ private: true, type: "module" }),
	);
	run(
		"npm",
		[
			"install",
			"--ignore-scripts",
			"--no-audit",
			"--no-fund",
			"--package-lock=false",
			path.join(outside, packed.filename),
		],
		outside,
	);
	const manifest = JSON.parse(
		await readFile(
			path.join(outside, "node_modules/@delulu/sdk/package.json"),
			"utf8",
		),
	);
	assert.equal(Object.keys(manifest.dependencies ?? {}).length, 0);
	await copyFile(
		path.join(outside, "node_modules/@delulu/sdk/examples/threads-review.mjs"),
		path.join(outside, "threads-review.mjs"),
	);
	const fixture = JSON.parse(
		await readFile(
			path.join(
				outside,
				"node_modules/@delulu/sdk/examples/threads-review.json",
			),
			"utf8",
		),
	);
	const input = JSON.stringify({
		...fixture,
		submitForReview: false,
		intent: "publish_now",
	});
	const preview = (...args) =>
		spawnSync(process.execPath, ["threads-review.mjs", ...args], {
			cwd: outside,
			input,
			encoding: "utf8",
			env: {},
		});
	const offline = preview();
	assert.equal(offline.status, 0, offline.stderr);
	const { params, body } = JSON.parse(offline.stdout);
	assert.equal(params.workspaceId, "workspace_test");
	assert.equal(body.submitForReview, true);
	assert.equal(body.intent, "schedule");
	assert.equal(body.externalSubmissionId, "submission_test");
	assert.equal(body.targets[0].connectionId, "connection_test");
	assert.equal(body.groups[0].segments[0].media[0].id, "media_test");
	assert.equal(preview("--submit-for-review").status, 1);
	assert.equal(preview("--publish").status, 1);
	await writeFile(
		path.join(outside, "smoke.mjs"),
		`
import assert from 'node:assert/strict';
import {createClient, operations} from '@delulu/sdk';
assert.deepEqual(Object.keys(operations).sort(),${JSON.stringify(Object.keys(operations).sort())});
let calls=0;
const c=createClient({baseUrl:'https://api.example.test',token:'private-key',fetch:async(url,init)=>{
  calls++; assert.equal(url,'https://api.example.test/v1/workspaces/customer%2Fa/posts?limit=10');
  assert.equal(init.headers.get('Authorization'),'Bearer private-key');
  return Response.json({data:[],nextCursor:null});
}});
await c.request('posts.list',{params:{workspaceId:'customer/a'},query:{limit:'10'}});
await assert.rejects(c.request('agentComputer.execute',{body:{}}));
assert.equal(calls,1);
`,
	);
	run(process.execPath, [path.join(outside, "smoke.mjs")], outside);
	await copyFile(
		path.join(root, "test/completion-fixtures.json"),
		path.join(outside, "completion-fixtures.json"),
	);
	for (const name of [
		"upload.test.mjs",
		"completion.test.mjs",
		"delivery-report.test.mjs",
	]) {
		const suite = await readFile(path.join(root, "test", name), "utf8");
		await writeFile(
			path.join(outside, name),
			suite.replace('"../index.js"', '"@delulu/sdk"'),
		);
		run(process.execPath, ["--test", name], outside);
	}
	const types = (
		await readFile(path.join(root, "test/types.mts"), "utf8")
	).replace('"../index.js"', '"@delulu/sdk"');
	await writeFile(path.join(outside, "smoke.mts"), types);
	await writeFile(
		path.join(outside, "tsconfig.json"),
		JSON.stringify({
			compilerOptions: {
				strict: true,
				noEmit: true,
				target: "ES2022",
				module: "NodeNext",
				moduleResolution: "NodeNext",
				lib: ["ES2022", "DOM"],
				types: [],
			},
			files: ["smoke.mts"],
		}),
	);
	run(
		process.execPath,
		[
			path.resolve(root, "../../node_modules/typescript/bin/tsc"),
			"--project",
			"tsconfig.json",
		],
		outside,
	);
	if (process.argv.includes("--api")) {
		assert.ok(
			process.env.DATABASE_URL,
			"Configure disposable PostgreSQL for --api",
		);
		await copyFile(
			path.join(root, "test/reviewed-post.mjs"),
			path.join(outside, "reviewed-post.mjs"),
		);
		const report = path.join(outside, "results.json");
		const api = spawnSync(
			"pnpm",
			[
				"--filter",
				"@delulu/http-api",
				"test:integration",
				"e2e.test.ts",
				"--reporter=default",
				"--reporter=json",
				`--outputFile.json=${report}`,
				"-t",
				"schedules a reviewed post through the installed JavaScript SDK",
			],
			{
				cwd: path.resolve(root, "../.."),
				stdio: "inherit",
				env: { ...process.env, DELULU_TEST_JS_SDK: outside },
			},
		);
		assert.equal(api.status, 0, "Installed SDK approval flow failed");
		assert.equal(
			JSON.parse(await readFile(report, "utf8")).numPassedTests,
			1,
			"The installed SDK case must run",
		);
	}
	console.log(
		`Packed SDK installed externally: JavaScript runtime, TypeScript consumers and ${Object.keys(operations).length} operations verified.`,
	);
} finally {
	await rm(outside, { recursive: true, force: true });
}
