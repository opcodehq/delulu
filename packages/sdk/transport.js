const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export class ResponseBodyFailure extends Error {
	constructor(reason) {
		super("The API response could not be read");
		this.reason = reason;
	}
}

export function responseByteLimit(value = DEFAULT_MAX_RESPONSE_BYTES) {
	if (!Number.isSafeInteger(value) || value < 1) {
		throw new TypeError("maxResponseBytes must be a positive safe integer");
	}
	return value;
}

/** Counts actual stream bytes, including when Content-Length is absent or false. */
export async function readResponseBody(response, { maxBytes, signal, abort }) {
	if (!response.body) {
		return "";
	}
	const decoder = new TextDecoder("utf-8", { fatal: true });
	const chunks = [];
	function decode(value, stream) {
		try {
			const text = decoder.decode(value, { stream });
			if (text) chunks.push(text);
		} catch {
			throw new ResponseBodyFailure("invalid_json");
		}
	}
	await consumeBytes(response.body, { maxBytes, signal, abort }, (chunk) =>
		decode(chunk, true),
	);
	decode(undefined, false);
	return chunks.join("");
}

export async function consumeBytes(body, { maxBytes, signal, abort }, consume) {
	const reader = body.getReader();
	const onAbort = () => {
		reader.cancel().catch(() => undefined);
	};
	signal.addEventListener("abort", onAbort, { once: true });
	try {
		if (signal.aborted) {
			throw new ResponseBodyFailure("interrupted_response");
		}
		let bytes = 0;
		while (true) {
			const chunk = await reader.read();
			if (signal.aborted) {
				throw new ResponseBodyFailure("interrupted_response");
			}
			if (chunk.done) {
				break;
			}
			if (!(chunk.value instanceof Uint8Array))
				throw new ResponseBodyFailure("interrupted_response");
			bytes += chunk.value.byteLength;
			if (bytes > maxBytes) {
				abort?.();
				throw new ResponseBodyFailure("response_too_large");
			}
			consume(chunk.value);
		}
	} catch (error) {
		if (error instanceof ResponseBodyFailure) {
			throw error;
		}
		throw new ResponseBodyFailure("interrupted_response");
	} finally {
		signal.removeEventListener("abort", onAbort);
		try {
			// Producer cleanup may never acknowledge cancellation; it must not hold the request open.
			reader.cancel().catch(() => undefined);
		} catch {
			// A failed stream may already be closed; release its reader in either case.
		} finally {
			reader.releaseLock();
		}
	}
}

export function parseSuccessBody(status, text, successResponses) {
	const mode = successResponses[String(status)];
	if (!mode) {
		throw new ResponseBodyFailure("unexpected_status");
	}
	if (mode === "empty") {
		if (text.trim().length > 0) {
			throw new ResponseBodyFailure("unexpected_body");
		}
		return undefined;
	}
	if (text.trim().length === 0) {
		throw new ResponseBodyFailure("empty_response");
	}
	try {
		return JSON.parse(text);
	} catch {
		throw new ResponseBodyFailure("invalid_json");
	}
}
