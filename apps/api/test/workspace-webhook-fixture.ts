import { vi } from "vitest";
export function deliveryFixture(
  workspaceId: string,
  eventType: "post.completed" | "analytics.completed",
  data: Record<string, unknown>
) {
  const timestamp = new Date().toISOString();
  const event = {
    id: "msg_unique",
    eventId: "evt_job_unique",
    eventType,
    timestamp,
  };
  const payload = {
    id: event.eventId,
    type: event.eventType,
    workspaceId,
    version: 1,
    occurredAt: timestamp,
    data,
  };
  const attempt = {
    id: "atmpt_1srOrx2ZWZBpBUvZwXKQmoEYga2",
    msgId: event.id,
    endpointId: "ep_original",
    url: "https://client.example.test/private",
    response: "sensitive",
    responseStatusCode: 503,
    responseDurationMs: 96,
    status: 2,
    triggerType: 0,
    timestamp,
  };
  const endpoint = {
    id: attempt.endpointId,
    url: attempt.url,
    disabled: false,
    channels: [] as string[],
    filterTypes: [event.eventType],
  };
  const keys: string[] = [];
  const calls = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      const basePath = `/api/v1/app/${workspaceId}`;
      if (
        url.origin !== "https://api.eu.svix.com" ||
        init?.redirect !== "manual" ||
        new Headers(init?.headers).get("authorization") !==
          "Bearer test.eu.fixture" ||
        !url.pathname.startsWith(basePath)
      ) {
        throw new Error("Unexpected webhook request");
      }
      switch (url.pathname.slice(basePath.length)) {
        case "/msg":
          if (
            url.searchParams.get("event_types") !== event.eventType ||
            url.searchParams.get("with_content") !== "false" ||
            url.searchParams.get("iterator") !== "next+cursor"
          ) {
            throw new Error("Unexpected webhook filters");
          }
          return Response.json({
            data: [{ ...event, payload }],
            done: false,
            iterator: "next-page",
          });
        case "/msg/evt_job_unique":
          return Response.json({ ...event, payload });
        case "/attempt/msg/msg_unique":
          return Response.json({
            data: [attempt],
            done: true,
            iterator: null,
          });
        case "/msg/msg_unique/attempt/atmpt_1srOrx2ZWZBpBUvZwXKQmoEYga2":
          return Response.json(attempt);
        case "/endpoint/ep_original":
          return Response.json(endpoint);
        case "/msg/msg_unique/endpoint/ep_original/resend":
          if (init?.method !== "POST") {
            throw new Error("Expected replay POST");
          }
          keys.push(new Headers(init?.headers).get("idempotency-key") ?? "");
          return new Response(null, { status: 202 });
        default:
          throw new Error("Unexpected provider route");
      }
    });
  return { timestamp, event, payload, attempt, endpoint, keys, calls };
}
