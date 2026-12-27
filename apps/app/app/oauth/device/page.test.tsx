import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import DeviceApprovalPage from "./page";

const authState = vi.hoisted(() => ({
  getToken: vi.fn<() => Promise<string | null>>(async () => "session-token"),
  isLoaded: true,
  isSignedIn: true,
}));

const searchParamsState = vi.hoisted(() => ({
  value: new URLSearchParams("user_code=ABCD-EFGH"),
}));

vi.mock("@delulu/auth", () => ({
  useAuth: () => authState,
  useUser: () => ({
    user: {
      primaryEmailAddress: { emailAddress: "user@example.com" },
    },
  }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParamsState.value,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  authState.isLoaded = true;
  authState.isSignedIn = true;
  authState.getToken.mockReset();
  authState.getToken.mockResolvedValue("session-token");
  searchParamsState.value = new URLSearchParams("user_code=ABCD-EFGH");
});

describe("DeviceApprovalPage", () => {
  it("waits until Clerk finishes loading before requesting a token or fetching transaction details", async () => {
    authState.isLoaded = false;

    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/oauth/device/transaction")) {
        return Response.json({
          clientId: "delulu-cli",
          clientName: "Delulu CLI",
          scopes: ["posts:read"],
          resource: "https://api.delulu.social",
          expiresAt: "2026-12-28T00:00:00.000Z",
        });
      }
      if (url.includes("/v1/me/workspaces")) {
        return Response.json({
          data: [
            {
              workspaceId: "ws_personal",
              name: "Personal",
              isPersonal: true,
              role: "owner",
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(<DeviceApprovalPage />);

    expect(authState.getToken).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    authState.isLoaded = true;
    rerender(<DeviceApprovalPage />);

    await waitFor(() =>
      expect(screen.getByText("Authorize Delulu CLI")).toBeTruthy()
    );
    expect(authState.getToken).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries null Clerk tokens after a sign-in redirect and completes approval", async () => {
    authState.getToken
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue("hydrated-session-token");

    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/oauth/device/transaction")) {
        expect(init?.headers).toMatchObject({
          authorization: "Bearer hydrated-session-token",
        });
        return Response.json({
          clientId: "delulu-cli",
          clientName: "Delulu CLI",
          scopes: ["posts:read", "accounts:read"],
          resource: "https://api.delulu.social",
          expiresAt: "2026-12-28T00:00:00.000Z",
        });
      }
      if (url.includes("/v1/me/workspaces")) {
        return Response.json({
          data: [
            {
              workspaceId: "ws_personal",
              name: "Personal",
              isPersonal: true,
              role: "owner",
            },
          ],
        });
      }
      if (url.includes("/oauth/device/approve")) {
        expect(JSON.parse(String(init?.body))).toEqual({
          user_code: "ABCD-EFGH",
          scope: "posts:read accounts:read",
          workspace_id: "ws_personal",
        });
        return Response.json({ approved: true });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<DeviceApprovalPage />);

    await waitFor(() =>
      expect(screen.getByText("Authorize Delulu CLI")).toBeTruthy()
    );
    const approveButton = screen.getByRole("button", { name: "Authorize" });
    expect((approveButton as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(approveButton);

    await waitFor(() =>
      expect(screen.getByText("Agent authorized")).toBeTruthy()
    );
  });

  it("shows an error instead of hanging when the device code is invalid or expired", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/oauth/device/transaction")) {
        return Response.json(
          {
            error: "invalid_grant",
            error_description: "Device code is invalid or expired",
          },
          { status: 400 }
        );
      }
      if (url.includes("/v1/me/workspaces")) {
        return Response.json({
          data: [
            {
              workspaceId: "ws_personal",
              name: "Personal",
              isPersonal: true,
              role: "owner",
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<DeviceApprovalPage />);

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Device code is invalid or expired"
      )
    );
    expect(screen.queryByText("Loading permissions…")).toBeNull();
  });
});
