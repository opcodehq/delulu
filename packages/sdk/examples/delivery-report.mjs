import { readDelivery } from "../delivery-selection.js";

export async function getDeliveryTarget(client, selection) {
	const { signal } = selection;
	const { target } = await readDelivery(selection, (params) =>
		client.request("posts.get", { params, signal }),
	);
	return target;
}

export async function deliveryReport(client, selection) {
	const { signal } = selection;
	return readDelivery(
		selection,
		(params) => client.request("posts.get", { params, signal }),
		(params, days) =>
			client.request("analytics.insights", {
				params,
				query: { windowDays: String(days) },
				signal,
			}),
	);
}
