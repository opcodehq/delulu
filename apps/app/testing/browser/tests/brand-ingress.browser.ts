import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();

for (const screen of ["welcome", "connection", "connection-help"] as const) {
  test(
    screen +
      " customer welcome pages contain long names, escape markup and support keyboard sign-in",
    async ({ page }) => {
      const title = "Studio <script>unsafe()</script> " + "W".repeat(44);
      const href = "/sign-in/" + "a".repeat(64);
      await page.goto("/__brand-entry");
      await page.waitForFunction(
        () => typeof Reflect.get(window, "welcomePage") === "function"
      );
      const markup = await page.evaluate(
        ({ title, href, screen }) =>
          Reflect.get(window, "welcomePage")(
            {
              displayName: title,
              publicSlug: "brand-" + "a".repeat(24),
              id: "test",
              revision: 1,
              accentColor: "#ffe35b",
              logoUrl: null,
              darkLogoUrl: null,
              privacyUrl:
                "https://legal.example.test/privacy?mode=full&view=mobile",
              termsUrl: null,
              supportUrl: "https://help.example.test",
            },
            href,
            screen
          ),
        { title, href, screen }
      );
      const requests: string[] = [];
      await page.route("**/*", (route) => {
        requests.push(route.request().url());
        return route.abort();
      });
      await page.setContent(markup);
      await expect(page.getByRole("heading")).toHaveText("Welcome to " + title);
      if (screen === "connection-help") {
        await expect(page.getByText("open Connected Accounts")).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Support" })
        ).toHaveAttribute("href", "https://help.example.test");
      }
      await expect(page.locator("script")).toHaveCount(0);
      const link = page.getByRole("link", {
        name: screen === "welcome" ? "Sign in" : "Open workspace",
      });
      await expect(link).toHaveAttribute("href", href);
      await expect(link).toHaveCSS("color", "rgb(0, 0, 0)");
      await page.keyboard.press("Tab");
      await expect(link).toBeFocused();
      await expect(page.getByRole("link", { name: "Privacy" })).toHaveAttribute(
        "href",
        "https://legal.example.test/privacy?mode=full&view=mobile"
      );
      for (const action of await page.getByRole("link").all()) {
        expect((await action.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth
        )
      ).toBe(true);
      expect(requests).toEqual([]);
      await page.screenshot({
        path: test.info().outputPath(screen + ".png"),
        fullPage: true,
        scale: "css",
      });
    }
  );
}
