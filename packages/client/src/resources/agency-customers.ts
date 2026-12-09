import type { ApiClient } from "../client.js";
import { mutationEffect, resourceEffect } from "../resource.js";
import { defineResourceEffects, type EndpointPayload } from "./shared.js";

export const createAgencyCustomerEffects = defineResourceEffects(
  ({ client }) => ({
    list: (agencyId: string) =>
      resourceEffect({
        queryKey: ["agencyCustomers", agencyId, "list"],
        effect: () => client.agencyCustomers.list({ params: { agencyId } }),
      }),
    create: (agencyId: string) =>
      mutationEffect({
        mutationKey: ["agencyCustomers", agencyId, "create"],
        effect: (
          payload: EndpointPayload<ApiClient["agencyCustomers"]["create"]>
        ) => client.agencyCustomers.create({ params: { agencyId }, payload }),
      }),
    access: (agencyId: string) =>
      resourceEffect({
        queryKey: ["agencyCustomers", agencyId, "access"],
        effect: () => client.agencyCustomers.access({ params: { agencyId } }),
      }),
    revokeAccess: (agencyId: string) =>
      mutationEffect({
        mutationKey: ["agencyCustomers", agencyId, "revokeAccess"],
        effect: (accessId: string) =>
          client.agencyCustomers.revokeAccess({
            params: { agencyId, accessId },
          }),
      }),
    invitations: (agencyId: string) =>
      resourceEffect({
        queryKey: ["agencyCustomers", agencyId, "invitations"],
        effect: () =>
          client.agencyCustomers.invitations({ params: { agencyId } }),
      }),
    invite: (agencyId: string) =>
      mutationEffect({
        mutationKey: ["agencyCustomers", agencyId, "invite"],
        effect: (
          payload: EndpointPayload<ApiClient["agencyCustomers"]["invite"]>
        ) => client.agencyCustomers.invite({ params: { agencyId }, payload }),
      }),
    revokeInvitation: (agencyId: string) =>
      mutationEffect({
        mutationKey: ["agencyCustomers", agencyId, "revokeInvitation"],
        effect: (invitationId: string) =>
          client.agencyCustomers.revokeInvitation({
            params: { agencyId, invitationId },
          }),
      }),
    accept: () =>
      mutationEffect({
        mutationKey: ["agencyCustomers", "accept"],
        effect: (token: string) =>
          client.agencyCustomers.accept({ payload: { token } }),
      }),
  })
);
