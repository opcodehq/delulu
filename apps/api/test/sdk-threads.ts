import { vi } from "vitest";

export function threadsInsightsFixture(profile: string, remoteId: string) {
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (
        url.origin !== "https://graph.threads.net" ||
        new Headers(init?.headers).get("authorization") !== "Bearer sdk-test"
      ) {
        throw new Error("Unexpected insights origin or credential");
      }
      const actions = ["likes", "replies", "quotes", "reposts"];
      switch (url.pathname) {
        case "/v1.0/" + profile + "/threads_insights":
          return Response.json({
            data: actions.map((name) => ({
              name,
              period: "day",
              total_value: { value: 0 },
            })),
          });
        case "/v1.0/" + profile + "/threads":
          return Response.json({
            data: [
              {
                id: remoteId,
                owner: { id: profile },
                text: "Release notes",
                media_type: "TEXT_POST",
                timestamp: new Date().toISOString(),
              },
            ],
          });
        case "/v1.0/" + remoteId + "/insights":
          return Response.json({
            data: ["views", ...actions].map((name) => ({
              name,
              period: "lifetime",
              values: [{ value: name === "views" ? 37 : 0 }],
            })),
          });
        default:
          throw new Error("Unexpected provider path " + url.pathname);
      }
    });
}
