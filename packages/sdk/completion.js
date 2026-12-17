import { consumeBytes } from "./transport.js";

const maxBytes = 65536;
const msgId = /^msg_[A-Za-z0-9_-]{1,180}$/;
const eventId = /^evt_[A-Za-z0-9_-]{1,180}$/;
const occurredAt =
	/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;
const timestamp = /^[1-9][0-9]{0,11}$/;
const v1 = /^v1,([A-Za-z0-9+/]{43}=)$/;
const day = /^\d{4}-\d\d-\d\d$/;
const identifier = (value) => typeof value === "string" && value.length > 0;
const count = (value) => Number.isSafeInteger(value) && value >= 0;
function decode(value) {
	const raw = atob(value);
	if (!raw || btoa(raw) !== value) {
		throw new Error("Invalid base64");
	}
	return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function validDay(value) {
	return (
		typeof value === "string" &&
		day.test(value) &&
		!value.startsWith("0000-") &&
		Number.isFinite(Date.parse(value)) &&
		new Date(value).toISOString().slice(0, 10) === value
	);
}

function matches(event, workspaceId, analytics) {
	if (
		!identifier(workspaceId) ||
		event?.workspaceId !== workspaceId ||
		event.version !== 1 ||
		!identifier(event.id) ||
		!eventId.test(event.id) ||
		!identifier(event.occurredAt) ||
		!occurredAt.test(event.occurredAt) ||
		!validDay(event.occurredAt.slice(0, 10)) ||
		event.occurredAt.slice(11, 13) > "23" ||
		!Number.isFinite(Date.parse(event.occurredAt)) ||
		!event.data
	)
		return false;
	const data = event.data;
	if (event.type === "post.completed") {
		const { published, failed, status } = data;
		return (
			identifier(data.postId) &&
			identifier(data.revisionId) &&
			count(published) &&
			count(failed) &&
			(published > 0 || failed > 0) &&
			status ===
				(failed === 0
					? "published"
					: published === 0
						? "failed"
						: "partially_failed")
		);
	}
	if (event.type !== "analytics.completed" || analytics !== true) return false;
	const { since, until, windowDays } = data;
	return (
		identifier(data.connectionId) &&
		count(windowDays) &&
		windowDays > 0 &&
		windowDays <= 90 &&
		[since, until].every(validDay) &&
		Date.parse(until) - Date.parse(since) === windowDays * 86400000
	);
}

async function authenticate(body, headers, secret) {
	const id = headers.get("svix-id");
	const stamp = headers.get("svix-timestamp");
	const signatures = headers.get("svix-signature");
	if (
		!id ||
		!msgId.test(id) ||
		!stamp ||
		!timestamp.test(stamp) ||
		Math.abs(Math.floor(Date.now() / 1000) - Number(stamp)) > 300 ||
		!signatures ||
		signatures.includes(", ") ||
		signatures.length > 4096 ||
		!secret.startsWith("whsec_")
	)
		return false;
	const key = await crypto.subtle.importKey(
		"raw",
		decode(secret.slice(6)),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	const prefix = new TextEncoder().encode(id + "." + stamp + ".");
	const signed = new Uint8Array(prefix.length + body.length);
	signed.set(prefix);
	signed.set(body, prefix.length);
	for (const entry of signatures.split(" ")) {
		const signature = v1.exec(entry);
		if (
			signature &&
			(await crypto.subtle.verify("HMAC", key, decode(signature[1]), signed))
		)
			return true;
	}
	return false;
}

async function snapshot(body, signal) {
	if (body instanceof Uint8Array) {
		if (body.byteLength > maxBytes) throw new Error();
		// A Node Buffer can be reused while Web Crypto runs.
		return new Uint8Array(body);
	}
	const buffer = new Uint8Array(maxBytes);
	let offset = 0;
	await consumeBytes(body, { maxBytes, signal }, (chunk) => {
		buffer.set(chunk, offset);
		offset += chunk.byteLength;
	});
	return buffer.subarray(0, offset);
}

export async function verifyCompletionWebhook({
	body,
	headers,
	secret,
	workspaceId,
	analytics = false,
	signal = new AbortController().signal,
}) {
	try {
		const bytes = await snapshot(body, signal);
		if (
			!signal.aborted &&
			(await authenticate(bytes, headers, secret)) &&
			!signal.aborted
		) {
			const event = JSON.parse(
				new TextDecoder("utf-8", { fatal: true }).decode(bytes),
			);
			if (matches(event, workspaceId, analytics)) return event;
		}
	} catch {
		// Never include the secret, signature or signed payload in rejection details.
	}
	throw new Error("Invalid completion webhook");
}
