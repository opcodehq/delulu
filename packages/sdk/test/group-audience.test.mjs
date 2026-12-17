import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	sdkGroupAudiences,
	selectPublicSdkGroups,
} from "../../contracts/src/group-audience.mjs";

const require = createRequire(import.meta.url);
const contractRequire = createRequire(
	new URL("../../contracts/package.json", import.meta.url),
);
function generationProbe(mutation, capture = false) {
	const output = capture
		? mkdtempSync(path.join(tmpdir(), "sdk-generation-"))
		: null;
	const script = `
    const { Api } = await import(${JSON.stringify(new URL("../../contracts/src/index.ts", import.meta.url).href)});
    const { HttpApiGroup, HttpApiEndpoint, OpenApi } = await import(${JSON.stringify(contractRequire.resolve("effect/http-api"))});
    const { Schema } = await import(${JSON.stringify(contractRequire.resolve("effect"))});
    ${mutation}
    process.argv.push(...${JSON.stringify(output ? ["--output-dir", output] : ["--check"])});
    await import(${JSON.stringify(new URL("../scripts/generate.ts", import.meta.url).href)});
  `;
	const result = spawnSync(
		process.execPath,
		[
			"--import",
			require.resolve("tsx"),
			"--input-type=module",
			"--eval",
			script,
		],
		{
			cwd: fileURLToPath(new URL("../../../", import.meta.url)),
			encoding: "utf8",
			timeout: 15_000,
		},
	);
	try {
		return {
			...result,
			declarations:
				output && result.status === 0
					? readFileSync(path.join(output, "operations.d.ts"), "utf8")
					: null,
			catalogSource:
				output && result.status === 0
					? readFileSync(path.join(output, "operations.js"), "utf8")
					: null,
			spec:
				output && result.status === 0
					? JSON.parse(readFileSync(path.join(output, "openapi.json"), "utf8"))
					: null,
		};
	} finally {
		if (output) rmSync(output, { recursive: true, force: true });
	}
}

test("actual generation rejects a new registered group even when it has no OpenAPI operations yet", () => {
	const result = generationProbe(
		`Api.groups.unclassifiedProvider = Api.add(HttpApiGroup.make("unclassifiedProvider")).groups.unclassifiedProvider;`,
	);
	assert.equal(result.error, undefined);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Unclassified API groups: unclassifiedProvider/);
});

test("actual generation rejects a stale audience decision after an API group is removed", () => {
	const result = generationProbe("delete Api.groups.health;");
	assert.equal(result.error, undefined);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Unknown API group audience entries: health/);
});

test("private publication decisions require concrete reasons", () => {
	const publicGroups = selectPublicSdkGroups(Object.keys(sdkGroupAudiences));
	const privateGroups = Object.entries(sdkGroupAudiences).filter(
		([, decision]) => decision.audience === "private",
	);
	assert.ok(privateGroups.length > 0);
	for (const [group, decision] of privateGroups) {
		assert.ok(decision.reason.trim());
		assert.equal(publicGroups.has(group), false);
	}
	assert.equal(publicGroups.has("posts"), true);
	assert.equal(publicGroups.has("articles"), true);
});

test("actual generation excludes a private registered group with a public-looking identifier", () => {
	const result = generationProbe(
		`Api.groups.health = HttpApiGroup.make("health").add(HttpApiEndpoint.get("probe", "/private-identifier-probe", { success: Schema.String }).annotate(OpenApi.Identifier, "posts.hiddenProbe"));`,
		true,
	);
	assert.equal(result.error, undefined);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.spec.paths["/private-identifier-probe"], undefined);
	assert.equal(result.catalogSource.includes('"posts.hiddenProbe"'), false);
	assert.equal(result.declarations.includes('"posts.hiddenProbe"'), false);
});

test("actual generation includes a public registered group with a private-looking identifier", () => {
	const result = generationProbe(
		`Api.groups.publicBrands = HttpApiGroup.make("publicBrands").add(HttpApiEndpoint.get("probe", "/public-identifier-probe", { success: Schema.String }).annotate(OpenApi.Identifier, "health.publicProbe"));`,
		true,
	);
	assert.equal(result.error, undefined);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(
		result.spec.paths["/public-identifier-probe"]?.get?.operationId,
		"health.publicProbe",
	);
	assert.equal(result.catalogSource.includes('"health.publicProbe"'), true);
	assert.equal(result.declarations.includes('"health.publicProbe"'), true);
});

test("actual generation distinguishes open, closed and typed dictionary objects", () => {
	const result = generationProbe(
		`Api.groups.publicBrands = HttpApiGroup.make("publicBrands").add(HttpApiEndpoint.get("probe", "/object-probe", { success: Schema.Struct({ open: Schema.Record(Schema.String, Schema.Unknown), closed: Schema.Record(Schema.String, Schema.Never), typed: Schema.Record(Schema.String, Schema.Number) }) }));`,
		true,
	);
	assert.equal(result.error, undefined);
	assert.equal(result.status, 0, result.stderr);
	const declaration =
		result.declarations.match(/"publicBrands.probe":.*$/m)?.[0] ?? "";
	assert.match(declaration, /"open": Record<string, unknown>/);
	assert.match(declaration, /"closed": Record<string, never>/);
	assert.match(
		declaration,
		/"typed": Record<string, \(number \| "Infinity" \| "-Infinity" \| "NaN"\)>/,
	);
});

test("a private decision with an empty reason cannot make an omission implicit", () => {
	assert.throws(
		() =>
			selectPublicSdkGroups(["pending"], {
				pending: { audience: "private", reason: "  " },
			}),
		/Private API group needs an omission reason: pending/,
	);
});
