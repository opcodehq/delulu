import type { ApiClient } from "../client.js";
import { mutationEffect, resourceEffect } from "../resource.js";
import { defineResourceEffects, type EndpointPayload } from "./shared.js";

const agencyCancellationKey = (agencyId: string, resource: string) =>
  ["agencies", agencyId, resource] as const;
export const createAgencyCancellationEffects = defineResourceEffects(
  ({ client }) => ({
    cancellation: (agencyId: string) =>
      resourceEffect({
        queryKey: agencyCancellationKey(agencyId, "billing-cancellation"),
        effect: () =>
          client.agencyCancellations.cancellation({ params: { agencyId } }),
      }),
    startCancellation: (agencyId: string) =>
      mutationEffect({
        mutationKey: agencyCancellationKey(
          agencyId,
          "billing-cancellation-start"
        ),
        invalidates: [agencyCancellationKey(agencyId, "billing-cancellation")],
        effect: (
          payload: EndpointPayload<ApiClient["billing"]["startCancellation"]>
        ) =>
          client.agencyCancellations.startCancellation({
            params: { agencyId },
            payload,
          }),
      }),
    acceptCancellationOffer: (agencyId: string) =>
      mutationEffect({
        mutationKey: agencyCancellationKey(
          agencyId,
          "billing-cancellation-offer"
        ),
        invalidates: [agencyCancellationKey(agencyId, "billing-cancellation")],
        effect: (id: string) =>
          client.agencyCancellations.acceptCancellationOffer({
            params: { agencyId, id },
          }),
      }),
    scheduleCancellation: (agencyId: string) =>
      mutationEffect({
        mutationKey: agencyCancellationKey(
          agencyId,
          "billing-cancellation-schedule"
        ),
        invalidates: [agencyCancellationKey(agencyId, "billing-cancellation")],
        effect: (input: {
          readonly id: string;
          readonly confirmation: string;
        }) =>
          client.agencyCancellations.scheduleCancellation({
            params: { agencyId, id: input.id },
            payload: { confirmation: input.confirmation },
          }),
      }),
    reactivateCancellation: (agencyId: string) =>
      mutationEffect({
        mutationKey: agencyCancellationKey(
          agencyId,
          "billing-cancellation-reactivate"
        ),
        invalidates: [agencyCancellationKey(agencyId, "billing-cancellation")],
        effect: (id: string) =>
          client.agencyCancellations.reactivateCancellation({
            params: { agencyId, id },
          }),
      }),
    abandonCancellation: (agencyId: string) =>
      mutationEffect({
        mutationKey: agencyCancellationKey(
          agencyId,
          "billing-cancellation-abandon"
        ),
        invalidates: [agencyCancellationKey(agencyId, "billing-cancellation")],
        effect: (id: string) =>
          client.agencyCancellations.abandonCancellation({
            params: { agencyId, id },
          }),
      }),
  })
);
