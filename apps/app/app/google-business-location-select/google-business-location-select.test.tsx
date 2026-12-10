import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GoogleBusinessLocationSelect } from "@/app/google-business-location-select/google-business-location-select";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("selection=test&state=signed"),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("preselects a verified location and keeps unverified ones unselectable", async () => {
  const fetcher = vi.fn().mockResolvedValue(
    Response.json({
      targets: [
        {
          id: "locations/z",
          title: "Pending Cafe",
          address: "2 Side St",
          eligible: false,
        },
        {
          id: "locations/a",
          title: "Main Bakery",
          address: "1 Main St",
          eligible: true,
        },
      ],
    })
  );
  vi.stubGlobal("fetch", fetcher);
  render(<GoogleBusinessLocationSelect />);
  const verified = await screen.findByRole("radio", {
    name: "Main Bakery 1 Main St",
  });
  const pending = screen.getByRole("radio", {
    name: "Pending Cafe Not verified · 2 Side St",
  });
  expect(verified.getAttribute("aria-checked")).toBe("true");
  expect(pending.hasAttribute("disabled")).toBe(true);
  expect(
    (
      screen.getByRole("button", {
        name: "Connect destination",
      }) as HTMLButtonElement
    ).disabled
  ).toBe(false);
  expect(String(fetcher.mock.calls[0]?.[0])).toContain(
    "/v1/connections/google-business/targets?selection=test&state=signed"
  );
});

it("explains that only verified locations can publish", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        targets: [
          { id: "locations/z", title: "Pending Cafe", eligible: false },
        ],
      })
    )
  );
  render(<GoogleBusinessLocationSelect />);
  expect(
    await screen.findByText("Google only accepts posts from verified", {
      exact: false,
    })
  ).toBeTruthy();
  expect(
    (
      screen.getByRole("button", {
        name: "Connect destination",
      }) as HTMLButtonElement
    ).disabled
  ).toBe(true);
});
