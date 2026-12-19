import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import Page from "@/app/b/[slug]/[action]/[[...steps]]/page";

const instancePath = /\/v1\/instance$/;
const session = vi.hoisted(() => vi.fn());
vi.mock("@delulu/auth/server", () => ({ auth: session }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("Not found");
  },
  redirect: (path: string) => {
    throw new Error("Redirect " + path);
  },
}));
const widgets = vi.hoisted(() => ({
  SignIn: vi.fn(() => null),
  SignUp: vi.fn(() => null),
}));
vi.mock("@delulu/auth", () => widgets);
vi.mock("@/shell/providers/brand", () => ({
  BrandScope: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/shell/brand-identity", () => ({
  BrandIdentity: () => null,
  BrandLinks: () => null,
}));

const brand = {
  id: "brand_id",
  publicSlug: "brand-111111111111111111111111",
  displayName: "North Studio",
  accentColor: "#123456",
  revision: 1,
  logoUrl: null,
  darkLogoUrl: null,
  termsUrl: null,
  privacyUrl: null,
  supportUrl: null,
};
const visit = (action: string, slug = brand.publicSlug) =>
  Page({ params: Promise.resolve({ slug, action, steps: ["factor-one"] }) });
const setup = (userId: string | null = null) => {
  session.mockResolvedValue({ userId });
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(brand));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("keeps nested sign-in steps scoped to a published brand without reading workspace data", async () => {
  const fetch = setup();
  const page = await visit("sign-in");
  renderToStaticMarkup(page);
  expect(widgets.SignIn.mock.calls[0]).toContainEqual(
    expect.objectContaining({
      path: "/b/" + brand.publicSlug + "/sign-in",
      signUpUrl: "/b/" + brand.publicSlug + "/sign-up",
      forceRedirectUrl: "/",
      signUpForceRedirectUrl: "/",
      routing: "path",
      appearance: expect.objectContaining({
        variables: {
          colorPrimary: "#123456",
          colorPrimaryForeground: "#ffffff",
        },
      }),
    })
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    expect.stringMatching(new RegExp("/v1/brands/" + brand.publicSlug + "$")),
    { cache: "no-store", redirect: "manual" }
  );
});
it("returns authenticated visitors to normal workspace selection", async () => {
  const fetch = setup("signed-in");
  await expect(visit("sign-up")).rejects.toThrow(new Error("Redirect /"));
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("keeps disabled registration on the same brand", async () => {
  const fetch = setup();
  fetch.mockResolvedValueOnce(Response.json({ registrationEnabled: false }));
  await expect(visit("sign-up")).rejects.toThrow(
    "Redirect /b/" + brand.publicSlug + "/sign-in?registration=disabled"
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("renders registration when enabled", async () => {
  const fetch = setup();
  fetch.mockResolvedValueOnce(Response.json({ registrationEnabled: true }));
  renderToStaticMarkup(await visit("sign-up"));
  expect(widgets.SignUp.mock.calls[0]).toContainEqual(
    expect.objectContaining({
      path: "/b/" + brand.publicSlug + "/sign-up",
      signInUrl: "/b/" + brand.publicSlug + "/sign-in",
      forceRedirectUrl: "/",
      signInForceRedirectUrl: "/",
      routing: "path",
    })
  );
});
it("rejects unknown actions and malformed slugs before making a request", async () => {
  const fetch = setup();
  await expect(visit("other")).rejects.toThrow("Not found");
  await expect(visit("sign-in", "../other")).rejects.toThrow("Not found");
  expect(fetch).not.toHaveBeenCalled();
  expect(session).not.toHaveBeenCalled();
});
it("checks again after the agency unpublishes the welcome page", async () => {
  const fetch = setup();
  await visit("sign-in");
  fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(visit("sign-up")).rejects.toThrow("Not found");
  expect(session).toHaveBeenCalledTimes(1);
});

it.each([
  "unavailable",
  "invalid",
  "missing",
  "offline",
])("withholds registration when instance settings are %s", async (mode) => {
  const fetch = setup();
  if (mode === "offline") {
    fetch.mockRejectedValueOnce(new TypeError("Network failure"));
  } else {
    fetch.mockResolvedValueOnce(
      mode === "unavailable"
        ? new Response(null, { status: 503 })
        : Response.json(
            mode === "missing" ? {} : { registrationEnabled: "false" }
          )
    );
  }
  await expect(visit("sign-up")).rejects.toThrow(
    "Redirect /b/" + brand.publicSlug + "/sign-in?registration=disabled"
  );
  expect(fetch).toHaveBeenLastCalledWith(expect.stringMatching(instancePath), {
    cache: "no-store",
    redirect: "manual",
  });
});
