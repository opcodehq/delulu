import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { operations } from "../operations.js";
import {
	sdkGroupAudiences,
	selectPublicSdkGroups,
} from "../scripts/group-audience.mjs";

const require = createRequire(import.meta.url);
const contractRequire = createRequire(
	new URL("../../contracts/package.json", import.meta.url),
);
const groupSeparator = /[._]/;

function generationProbe(mutation) {
	const script = `
    const { Api } = await import(${JSON.stringify(new URL("../../contracts/src/index.ts", import.meta.url).href)});
    const { HttpApiGroup } = await import(${JSON.stringify(contractRequire.resolve("effect/http-api"))});
    ${mutation}
    process.argv.push("--check");
    await import(${JSON.stringify(new URL("../scripts/generate.ts", import.meta.url).href)});
  `;
	return spawnSync(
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

test("private groups require concrete reasons and remain absent from every published operation", () => {
	const publicGroups = selectPublicSdkGroups(Object.keys(sdkGroupAudiences));
	const privateGroups = Object.entries(sdkGroupAudiences).filter(
		([, decision]) => decision.audience === "private",
	);
	assert.ok(privateGroups.length > 0);
	for (const [group, decision] of privateGroups) {
		assert.ok(decision.reason.trim());
		assert.equal(publicGroups.has(group), false);
		assert.ok(
			Object.keys(operations).every(
				(id) => id.split(groupSeparator)[0] !== group,
			),
		);
	}
	for (const id of Object.keys(operations))
		assert.equal(publicGroups.has(id.split(groupSeparator)[0]), true);
	assert.equal(publicGroups.has("posts"), true);
	assert.equal(publicGroups.has("articles"), true);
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
