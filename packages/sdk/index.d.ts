import type { Operations } from "./operations.js";
export { operations } from "./operations.js";
export type { Operations, Schemas } from "./operations.js";

export interface ClientOptions {
	/** API origin, or self-hosted API base path. No credentials or query string. */
	readonly baseUrl: string;
	/** Retrieved for each call to allow token rotation and short-lived delegation. */
	readonly token?:
		| string
		| (() => string | undefined | Promise<string | undefined>);
	readonly fetch?: (
		...args: Parameters<typeof globalThis.fetch>
	) => ReturnType<typeof globalThis.fetch>;
	/** Maximum actual response-body bytes, including errors. Defaults to 8 MiB. */
	readonly maxResponseBytes?: number;
}
export interface RequestOptions {
	readonly signal?: AbortSignal;
}
export type OperationInput<K extends keyof Operations> =
	Operations[K]["input"] & RequestOptions;
type RequestArguments<K extends keyof Operations> =
	{} extends Operations[K]["input"]
		? [input?: OperationInput<K>]
		: [input: OperationInput<K>];

export interface DeluluClient {
	/** One call per request; writes are not retried automatically. */
	request<K extends keyof Operations>(
		operation: K,
		...args: RequestArguments<K>
	): Promise<Operations[K]["output"]>;
}
export declare function createClient(options: ClientOptions): DeluluClient;
/** Read all active accounts, rejecting inconsistent pages without returning partial results. */
export declare function listWorkspaceAccounts(
	client: DeluluClient,
	input: RequestOptions & {
		readonly workspaceId: string;
		readonly authorizationId?: string;
	},
): Promise<Operations["connections.list"]["output"]["data"]>;
export type ProtocolFailureReason =
	| "unexpected_status"
	| "unexpected_body"
	| "empty_response"
	| "invalid_json"
	| "response_too_large"
	| "interrupted_response";
export declare class DeluluProtocolError extends Error {
	readonly reason: ProtocolFailureReason;
	readonly status: number;
	readonly requestId?: string;
	readonly retryAfter?: string;
	/** A write was sent but its result could not be confirmed. Never retry blindly. */
	readonly mayHaveSucceeded: boolean;
	constructor(input: {
		reason: ProtocolFailureReason;
		status: number;
		requestId?: string;
		retryAfter?: string;
		mayHaveSucceeded: boolean;
	});
}
export declare class DeluluApiError extends Error {
	readonly status: number;
	readonly body: unknown;
	readonly requestId?: string;
	readonly retryAfter?: string;
	readonly code?: string;
	constructor(input: {
		status: number;
		body: unknown;
		requestId?: string;
		retryAfter?: string;
	});
}

export declare function uploadMedia(
	client: DeluluClient,
	input: RequestOptions & {
		readonly workspaceId: string;
		readonly storageOrigin: string;
		readonly filename: string;
		readonly file: Blob;
		readonly altText?: string;
		readonly onReserved?: (mediaId: string) => void | Promise<void>;
	},
): Promise<Operations["media.complete"]["output"][number]>;

export interface DeliverySelection extends RequestOptions {
	readonly workspaceId: string;
	readonly postId: string;
	readonly revisionId: string;
	readonly targetId: string;
}
export type DeliveryTarget =
	Operations["posts.get"]["output"]["targets"][number];
type Insights = Operations["analytics.insights"]["output"];
export interface DeliveryReport {
	readonly target: DeliveryTarget;
	readonly metrics: Insights["topPosts"][number] | null;
	readonly reporting:
		| (Insights["reporting"] & Pick<Insights, "cachedAt" | "stale">)
		| null;
}
/** Check the selected delivery using posts:read alone. */
export declare function getDeliveryTarget(
	client: DeluluClient,
	selection: DeliverySelection,
): Promise<DeliveryTarget>;
/** Include matching metrics from seven-day insights with stats:read. */
export declare function deliveryReport(
	client: DeluluClient,
	selection: DeliverySelection,
): Promise<DeliveryReport>;

interface CompletionEnvelope {
	readonly id: string;
	readonly workspaceId: string;
	readonly version: 1;
	readonly occurredAt: string;
}
export interface PostCompletion extends CompletionEnvelope {
	readonly type: "post.completed";
	readonly data: {
		readonly postId: string;
		readonly revisionId: string;
		readonly status: "published" | "partially_failed" | "failed";
		readonly published: number;
		readonly failed: number;
	};
}
export interface AnalyticsCompletion extends CompletionEnvelope {
	readonly type: "analytics.completed";
	readonly data: {
		readonly connectionId: string;
		readonly windowDays: number;
		readonly since: string;
		readonly until: string;
	};
}
/** Authenticate the unmodified delivery. Deduplicate the returned event ID in durable storage. */
export declare function verifyCompletionWebhook(input: {
	readonly body: Uint8Array | ReadableStream<Uint8Array>;
	readonly signal?: AbortSignal;
	readonly headers: Headers;
	readonly secret: string;
	readonly workspaceId: string;
	readonly analytics?: boolean;
}): Promise<PostCompletion | AnalyticsCompletion>;

/** Read posts lazily, retaining IDs to reject duplicates across batches. */
export declare function iterateWorkspacePosts(
	client: DeluluClient,
	input: RequestOptions & {
		readonly workspaceId: string;
		readonly status?: string;
		readonly pageSize?: number;
	},
): AsyncGenerator<Operations["posts.list"]["output"]["data"][number], void>;
