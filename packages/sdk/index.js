import { resolveWorkspaceAccounts, validOffsetPage } from "./account-pages.js";
import { operations } from "./operations.js";
import {
	parseSuccessBody,
	ResponseBodyFailure,
	readResponseBody,
	responseByteLimit,
} from "./transport.js";

export { verifyCompletionWebhook } from "./completion.js";
export { operations } from "./operations.js";

const TRAILING_SLASH = /\/$/;
const PRINTABLE_TOKEN = /^[\x21-\x7e]+$/;
const PATH_PLACEHOLDER = /\{[^}]+\}/;

const PROTOCOL_MESSAGES = {
	unexpected_status: "The API returned an undocumented success status.",
	unexpected_body: "The API returned a body where none was documented.",
	empty_response: "The API returned an empty response where JSON was required.",
	invalid_json: "The API returned invalid JSON.",
	response_too_large: "The API response exceeded the configured size limit.",
	interrupted_response: "The API response was interrupted.",
};

export class DeluluProtocolError extends Error {
	constructor({ reason, status, requestId, retryAfter, mayHaveSucceeded }) {
		super(
			`${PROTOCOL_MESSAGES[reason]}${mayHaveSucceeded ? " The write may have succeeded; verify the outcome before retrying." : ""}`,
		);
		this.name = "DeluluProtocolError";
		this.reason = reason;
		this.status = status;
		this.requestId = requestId;
		this.retryAfter = retryAfter;
		this.mayHaveSucceeded = mayHaveSucceeded;
	}
}

export class DeluluApiError extends Error {
	constructor({ status, body, requestId, retryAfter }) {
		const detail = body?.error ?? body;
		super(
			typeof detail?.message === "string"
				? detail.message
				: `Delulu API returned ${status}`,
		);
		this.name = "DeluluApiError";
		this.status = status;
		this.body = body;
		this.requestId = requestId;
		this.retryAfter = retryAfter;
		this.code =
			typeof detail?.code === "string"
				? detail.code
				: typeof detail?._tag === "string"
					? detail._tag
					: undefined;
	}
}

const cancelledRequest = () =>
	new DOMException("The request was cancelled.", "AbortError");

async function resolveCredential(token, signal) {
	if (signal?.aborted) throw cancelledRequest();
	if (typeof token !== "function") return token;
	if (!signal) return token();
	let onAbort;
	const cancelled = new Promise((_, reject) => {
		onAbort = () => reject(cancelledRequest());
		signal.addEventListener("abort", onAbort, { once: true });
	});
	try {
		const credential = Promise.resolve().then(() => {
			if (signal.aborted) throw cancelledRequest();
			return token();
		});
		return await Promise.race([credential, cancelled]);
	} finally {
		signal.removeEventListener("abort", onAbort);
	}
}

/** A portable fetch client. Requests are never automatically retried. */
export function createClient({
	baseUrl,
	token,
	fetch: transport = globalThis.fetch,
	maxResponseBytes,
}) {
	const maxBytes = responseByteLimit(maxResponseBytes);
	const base = new URL(baseUrl);
	if (
		!["http:", "https:"].includes(base.protocol) ||
		base.username ||
		base.password ||
		base.search ||
		base.hash
	) {
		throw new TypeError(
			"baseUrl must be an HTTP(S) origin or path without credentials, query or fragment",
		);
	}
	if (typeof transport !== "function") {
		throw new TypeError("A fetch implementation is required");
	}
	const prefix = base.toString().replace(TRAILING_SLASH, "");

	return {
		async request(operationId, input = {}) {
			if (!Object.hasOwn(operations, operationId)) {
				throw new TypeError(`Unknown public operation: ${operationId}`);
			}
			const operation = operations[operationId];
			for (const name of Object.keys(input.params ?? {})) {
				if (!operation.pathParams.includes(name)) {
					throw new TypeError(`Unknown path parameter: ${name}`);
				}
			}
			let pathname = operation.path;
			for (const parameter of operation.pathParams) {
				const value = input.params?.[parameter];
				if (
					value === undefined ||
					value === null ||
					String(value).length === 0
				) {
					throw new TypeError(`Missing path parameter: ${parameter}`);
				}
				if (String(value) === "." || String(value) === "..") {
					throw new TypeError(`Invalid path parameter: ${parameter}`);
				}
				pathname = pathname.replace(
					`{${parameter}}`,
					encodeURIComponent(String(value)),
				);
			}
			if (PATH_PLACEHOLDER.test(pathname)) {
				throw new TypeError("Unresolved operation path");
			}
			const url = new URL(prefix + pathname);
			for (const [key, value] of Object.entries(input.query ?? {})) {
				if (!operation.queryParams.includes(key)) {
					throw new TypeError(`Unknown query parameter: ${key}`);
				}
				if (value === undefined || value === null) {
					continue;
				}
				for (const item of Array.isArray(value) ? value : [value]) {
					url.searchParams.append(key, String(item));
				}
			}
			let headers;
			try {
				headers = new Headers(input.headers);
			} catch {
				throw new TypeError("Invalid operation headers");
			}
			for (const name of headers.keys()) {
				if (!operation.headerParams.includes(name)) {
					throw new TypeError(`Unknown operation header: ${name}`);
				}
			}
			headers.set("Accept", "application/json");
			const credential = operation.authenticated
				? await resolveCredential(token, input.signal)
				: undefined;
			if (operation.authenticated && !credential) {
				throw new TypeError("An API token is required for this operation");
			}
			if (credential) {
				if (
					typeof credential !== "string" ||
					!PRINTABLE_TOKEN.test(credential)
				) {
					throw new TypeError("Invalid bearer token");
				}
				headers.set("Authorization", `Bearer ${credential}`);
			}
			if (input.body !== undefined) {
				headers.set("Content-Type", "application/json");
			}
			const controller = new AbortController();
			const forwardAbort = () => controller.abort();
			input.signal?.addEventListener("abort", forwardAbort, { once: true });
			if (input.signal?.aborted) controller.abort();
			try {
				if (controller.signal.aborted) throw cancelledRequest();
				const response = await transport(url.toString(), {
					method: operation.method,
					headers,
					body:
						input.body === undefined ? undefined : JSON.stringify(input.body),
					signal: controller.signal,
					redirect: "manual",
				});
				try {
					const text = await readResponseBody(response, {
						maxBytes,
						signal: controller.signal,
						abort: () => controller.abort(),
					});
					if (response.ok)
						return parseSuccessBody(
							response.status,
							text,
							operation.successResponses,
						);
					let body;
					try {
						body = text ? JSON.parse(text) : undefined;
					} catch {
						body = {
							error: { message: "The API returned a non-JSON response" },
						};
					}
					throw new DeluluApiError({
						status: response.status,
						body,
						requestId: response.headers.get("x-request-id") ?? undefined,
						retryAfter: response.headers.get("retry-after") ?? undefined,
					});
				} catch (error) {
					if (!(error instanceof ResponseBodyFailure)) throw error;
					throw new DeluluProtocolError({
						reason: error.reason,
						status: response.status,
						requestId: response.headers.get("x-request-id") ?? undefined,
						retryAfter: response.headers.get("retry-after") ?? undefined,
						mayHaveSucceeded: operation.method !== "GET",
					});
				}
			} finally {
				input.signal?.removeEventListener("abort", forwardAbort);
			}
		},
	};
}
export { uploadMedia } from "./upload.js";

export function listWorkspaceAccounts(
	client,
	{ workspaceId, authorizationId, signal },
) {
	return resolveWorkspaceAccounts(async ({ limit, offset = 0 }) => {
		const page = await client.request("connections.list", {
			params: { workspaceId },
			query: { limit: String(limit), offset: String(offset), authorizationId },
			signal,
		});
		if (
			authorizationId !== undefined &&
			page?.data?.some(
				(account) => account?.authorizationId !== authorizationId,
			)
		) {
			throw new Error("Account authorization changed during pagination.");
		}
		return page;
	});
}

export {
	deliveryReport,
	getDeliveryTarget,
} from "./examples/delivery-report.mjs";

export async function* iterateWorkspacePosts(
	client,
	{ workspaceId, status, pageSize = 20, signal },
) {
	if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
		throw new RangeError("pageSize must be an integer from 1 through 100.");
	}
	const statuses = new Set(
		status
			?.split(",")
			.map((value) => value.trim())
			.filter(Boolean),
	);
	const seen = new Set();
	let total;
	while (seen.size !== total) {
		if (signal?.aborted) {
			throw cancelledRequest();
		}
		const page = await client.request("posts.list", {
			params: { workspaceId },
			query: { limit: String(pageSize), offset: String(seen.size), status },
			signal,
		});
		if (
			!validOffsetPage(page, seen, total, pageSize) ||
			page.data.some(
				(post) =>
					post.workspaceId !== workspaceId ||
					(statuses.size && !statuses.has(post.status)),
			)
		) {
			throw new Error(
				"Post list changed during pagination. Restart the listing.",
			);
		}
		total = page.total;
		for (const post of page.data) {
			if (signal?.aborted) {
				throw cancelledRequest();
			}
			seen.add(post.id);
			yield post;
		}
	}
}
