const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

function trustedOrigin(value) {
	const url = new URL(value);
	if (
		url.origin !== value ||
		!(
			url.protocol === "https:" ||
			(url.protocol === "http:" && localHosts.has(url.hostname))
		)
	) {
		throw new TypeError(
			"Expected a trusted HTTPS storage origin without a trailing slash",
		);
	}
	return url.origin;
}

function validateTicket(tickets, origin, file) {
	const ticket = Array.isArray(tickets) && tickets.length === 1 && tickets[0];
	const invalid = new Error("Invalid media upload ticket");
	if (
		!ticket ||
		typeof ticket.mediaId !== "string" ||
		!ticket.mediaId ||
		typeof ticket.bucketKey !== "string" ||
		!ticket.bucketKey ||
		typeof ticket.uploadUrl !== "string" ||
		!URL.canParse(ticket.uploadUrl)
	)
		throw invalid;
	const url = new URL(ticket.uploadUrl);
	const headers = ticket.uploadHeaders;
	if (
		url.origin !== origin ||
		url.protocol === "blob:" ||
		url.username ||
		url.password ||
		url.hash ||
		!headers ||
		Object.keys(headers).length !== 3 ||
		headers["content-type"] !== file.type ||
		headers["content-length"] !== String(file.size) ||
		headers["if-none-match"] !== "*"
	)
		throw invalid;
	return ticket;
}

export async function uploadMedia(
	client,
	{ workspaceId, storageOrigin, filename, file, altText, signal, onReserved },
) {
	const origin = trustedOrigin(storageOrigin);
	if (!(file instanceof Blob && file.size && file.type && filename?.trim())) {
		throw new TypeError(
			"Expected a filename and nonempty Blob with a media type",
		);
	}
	const params = { workspaceId };
	const tickets = await client.request("media.uploads", {
		params,
		signal,
		body: [{ filename, contentType: file.type, sizeBytes: file.size, altText }],
	});
	const { mediaId, bucketKey, uploadUrl } = validateTicket(
		tickets,
		origin,
		file,
	);
	await onReserved?.(mediaId);
	signal?.throwIfAborted();
	// Fetch supplies the signed Content-Length from the immutable Blob.
	const response = await fetch(uploadUrl, {
		method: "PUT",
		body: file,
		signal,
		headers: { "content-type": file.type, "if-none-match": "*" },
		credentials: "omit",
		redirect: "manual",
		referrerPolicy: "no-referrer",
	}).catch(() => {
		signal?.throwIfAborted();
		throw new Error("Could not confirm media upload");
	});
	await response.body?.cancel().catch(() => undefined);
	if (!response.ok)
		throw new Error("Media upload returned HTTP " + response.status);
	const receipts = await client.request("media.complete", {
		params,
		signal,
		body: [{ mediaId }],
	});
	const media = Array.isArray(receipts) && receipts.length === 1 && receipts[0];
	if (
		!media ||
		media.id !== mediaId ||
		media.bucketKey !== bucketKey ||
		media.sizeBytes !== String(file.size) ||
		media.status !== "ready"
	)
		throw new Error("Invalid media completion receipt");
	return media;
}
