import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { publicApi } from "../../contracts/src/public-api.ts";

// Generation uses repository tooling. The distributed client has no dependencies.
const contractRequire = createRequire(
	new URL("../../contracts/package.json", import.meta.url),
);
const { OpenApi } = await import(contractRequire.resolve("effect/http-api"));
interface JsonSchema {
	$ref?: string;
	const?: unknown;
	enum?: unknown[];
	oneOf?: JsonSchema[];
	anyOf?: JsonSchema[];
	allOf?: JsonSchema[];
	type?: string | string[];
	items?: JsonSchema;
	required?: string[];
	properties?: Record<string, JsonSchema>;
	additionalProperties?: boolean | JsonSchema;
}
interface Parameter {
	name: string;
	in: string;
	required?: boolean;
	schema?: JsonSchema;
}
interface Content {
	content?: Record<string, { schema?: JsonSchema }>;
}
interface Operation {
	operationId: string;
	tags?: string[];
	parameters?: Parameter[];
	security?: unknown[];
	requestBody?: Content & { required?: boolean };
	responses: Record<string, Content>;
}
type Method = "get" | "post" | "put" | "patch" | "delete";
type PathItem = Partial<Record<Method, Operation>> & {
	parameters?: Parameter[];
};
interface Specification {
	paths: Record<string, PathItem>;
	tags?: Array<{ name: string }>;
	security?: unknown[];
	components?: { schemas?: Record<string, JsonSchema> };
}
const spec = OpenApi.fromApi(publicApi()) as Specification;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputOption = process.argv.indexOf("--output-dir");
if (outputOption !== -1 && !process.argv[outputOption + 1]) {
	throw new Error("--output-dir requires a directory");
}
const outputDirectory =
	outputOption === -1 ? root : path.resolve(process.argv[outputOption + 1]);

const methods: Method[] = ["get", "post", "put", "patch", "delete"];
const SUCCESS_STATUS = /^2\d\d$/;
const catalog: Record<
	string,
	{
		method: string;
		path: string;
		pathParams: string[];
		queryParams: string[];
		headerParams: string[];
		authenticated: boolean;
		successResponses: Record<string, "json" | "empty">;
	}
> = {};
const paths: Record<string, PathItem> = {};
const operationTypes: string[] = [];
const schemaDefs = spec.components?.schemas ?? {};
const referencedSchemas = new Set<string>();
const property = (name: string) => JSON.stringify(name);

function type(schema: JsonSchema | boolean | undefined): string {
	if (schema === true || schema === undefined) {
		return "unknown";
	}
	if (schema === false) {
		return "never";
	}
	if (schema.$ref) {
		const name = schema.$ref.split("/").at(-1);
		if (!(name && schemaDefs[name])) {
			throw new Error(`Unknown schema reference: ${schema.$ref}`);
		}
		referencedSchemas.add(name);
		return `Schemas[${property(name)}]`;
	}
	if (Object.hasOwn(schema, "const")) {
		return JSON.stringify(schema.const) ?? "unknown";
	}
	if (schema.enum) {
		return (
			schema.enum.map((v: unknown) => JSON.stringify(v)).join(" | ") || "never"
		);
	}
	if (schema.oneOf || schema.anyOf) {
		return `(${(schema.oneOf ?? schema.anyOf).map(type).join(" | ")})`;
	}
	if (schema.allOf) {
		return `(${schema.allOf.map(type).join(" & ")})`;
	}
	if (Array.isArray(schema.type)) {
		return schema.type.map((t) => type({ ...schema, type: t })).join(" | ");
	}
	switch (schema.type) {
		case "null":
			return "null";
		case "boolean":
			return "boolean";
		case "integer":
		case "number":
			return "number";
		case "string":
			return "string";
		case "array":
			return `Array<${type(schema.items)}>`;
		case "object": {
			const required = new Set(schema.required ?? []);
			const fields = Object.entries(schema.properties ?? {}).map(
				([name, value]) =>
					`${property(name)}${required.has(name) ? "" : "?"}: ${type(value)};`,
			);
			if (fields.length === 0) {
				return `Record<string, ${schema.additionalProperties === false ? "never" : type(schema.additionalProperties)}>`;
			}
			const fixed = `{ ${fields.join(" ")} }`;
			if (schema.additionalProperties === false) {
				return fixed;
			}
			if (
				schema.additionalProperties === undefined ||
				schema.additionalProperties === true
			) {
				return `${fixed} & Record<string, unknown>`;
			}
			throw new Error(
				"Mixed fixed properties and typed additional properties need explicit declaration support",
			);
		}
		default:
			return "unknown";
	}
}

for (const [url, entries] of Object.entries(spec.paths)) {
	for (const method of methods) {
		const operation = entries[method];
		if (!operation) {
			continue;
		}
		const id = operation.operationId as string;
		if (!id) {
			throw new Error(`Missing operation ID: ${method} ${url}`);
		}
		if (catalog[id]) {
			throw new Error(`Duplicate operation ID: ${id}`);
		}
		paths[url] ??= {};
		paths[url][method] = operation;
		const params: Parameter[] = [
			...(entries.parameters ?? []),
			...(operation.parameters ?? []),
		];
		const input: string[] = [];
		for (const location of ["path", "query", "header"] as const) {
			const selected = params.filter((p) => p.in === location);
			if (!selected.length) {
				continue;
			}
			const fields = selected
				.map(
					(p) =>
						`${property(p.name)}${p.required ? "" : "?"}: ${type(p.schema)};`,
				)
				.join(" ");
			input.push(
				`${location === "path" ? "params" : location === "header" ? "headers" : "query"}${selected.some((p) => p.required) ? "" : "?"}: { ${fields} };`,
			);
		}
		if (operation.requestBody) {
			const body = operation.requestBody.content?.["application/json"]?.schema;
			if (!body) {
				throw new Error(`Unsupported request body: ${id}`);
			}
			input.push(
				`body${operation.requestBody.required ? "" : "?"}: ${type(body)};`,
			);
		}
		const successResponses: Record<string, "json" | "empty"> = {};
		const responses = Object.entries(operation.responses)
			.filter(([code]) => SUCCESS_STATUS.test(code))
			.map(([code, response]) => {
				if (!response.content || Object.keys(response.content).length === 0) {
					successResponses[code] = "empty";
					return "void";
				}
				const schema = response.content["application/json"]?.schema;
				if (!schema)
					throw new Error(`Unsupported success response: ${id} ${code}`);
				successResponses[code] = "json";
				return type(schema);
			});
		if (!responses.length) {
			throw new Error(`No success response: ${id}`);
		}
		operationTypes.push(
			`  ${property(id)}: { input: { ${input.join(" ")} }; output: ${[...new Set(responses)].join(" | ")} };`,
		);
		catalog[id] = {
			method: method.toUpperCase(),
			path: url,
			pathParams: params.filter((p) => p.in === "path").map((p) => p.name),
			queryParams: params.filter((p) => p.in === "query").map((p) => p.name),
			headerParams: params
				.filter((p) => p.in === "header")
				.map((p) => p.name.toLowerCase()),
			authenticated: (operation.security ?? spec.security ?? []).length > 0,
			successResponses,
		};
	}
}
if (!Object.keys(catalog).length) {
	throw new Error("Public operation selection is empty");
}
const schemaTypes: string[] = [];
const schemas: Record<string, JsonSchema> = {};
function collectSchemaReferences(value: unknown): void {
	if (Array.isArray(value)) {
		for (const child of value) collectSchemaReferences(child);
		return;
	}
	if (!value || typeof value !== "object") return;
	for (const [key, child] of Object.entries(value)) {
		if (
			key === "$ref" &&
			typeof child === "string" &&
			child.startsWith("#/components/schemas/")
		) {
			const name = child.slice("#/components/schemas/".length);
			if (!schemaDefs[name])
				throw new Error(`Unknown schema reference: ${child}`);
			referencedSchemas.add(name);
		} else collectSchemaReferences(child);
	}
}
collectSchemaReferences(paths);
for (const name of referencedSchemas) {
	schemas[name] = schemaDefs[name];
	collectSchemaReferences(schemaDefs[name]);
	schemaTypes.push(`  ${property(name)}: ${type(schemaDefs[name])};`);
}
const generated =
	"// Generated from the public typed contract. Run pnpm --filter @delulu/sdk generate.\n";
const selectedTags = new Set(
	Object.values(paths).flatMap((item) =>
		methods.flatMap((method) => item[method]?.tags ?? []),
	),
);
// Share the same dependency-free readers across the SDK, CLI and MCP.
async function reader(name: string) {
	const source = `../../client/src/${name}.ts`;
	const { outputText } = ts.transpileModule(
		await readFile(new URL(source, import.meta.url), "utf8"),
		{
			compilerOptions: {
				target: ts.ScriptTarget.ES2022,
				module: ts.ModuleKind.ESNext,
			},
		},
	);
	return (
		`// Generated from packages/client/src/${name}.ts. Run pnpm --filter @delulu/sdk generate.\n` +
		outputText
	);
}
const outputs = {
	"account-pages.js": await reader("account-pages"),
	"delivery-selection.js": await reader("delivery-selection"),
	"operations.js": `${generated}const catalog = ${JSON.stringify(catalog, null, 2)};\nfor (const operation of Object.values(catalog)) {\n  Object.freeze(operation.pathParams);\n  Object.freeze(operation.queryParams);\n  Object.freeze(operation.headerParams);\n  Object.freeze(operation.successResponses);\n  Object.freeze(operation);\n}\nexport const operations = Object.freeze(catalog);\n`,
	"operations.d.ts": `${generated}export interface Schemas {\n${schemaTypes.join("\n")}\n}\nexport interface Operations {\n${operationTypes.join("\n")}\n}\nexport declare const operations: Readonly<Record<keyof Operations, Readonly<{ method: string; path: string; pathParams: readonly string[]; queryParams: readonly string[]; headerParams: readonly string[]; authenticated: boolean; successResponses: Readonly<Record<string, "json" | "empty">> }>>>;\n`,
	"openapi.json": `${JSON.stringify({ ...spec, paths, tags: spec.tags?.filter((tag) => selectedTags.has(tag.name)), components: { ...spec.components, schemas } }, null, 2)}\n`,
};
for (const [name, value] of Object.entries(outputs)) {
	const file = path.join(outputDirectory, name);
	if (process.argv.includes("--check")) {
		if ((await readFile(file, "utf8")) !== value) {
			throw new Error(`Generated file out of date: ${name}`);
		}
	} else {
		await mkdir(outputDirectory, { recursive: true });
		await writeFile(file, value);
	}
}
console.log(
	`Public SDK contract: ${Object.keys(catalog).length} operations, ${referencedSchemas.size} schemas.`,
);
