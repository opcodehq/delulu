import { describe, expect, it } from "vitest";
import { defaultEmailBrand, renderBrandEmail } from "./brand-email";

describe("agency email appearance", () => {
  it("includes the approved brand, reply address and support links and escapes authored values", () => {
    const message = renderBrandEmail(
      {
        displayName: "Studio <North>",
        logoUrl: "https://studio.example/logo.png",
        supportEmail: "help@studio.example",
        supportUrl: "https://studio.example/support",
        privacyUrl: "https://studio.example/privacy",
        termsUrl: "https://studio.example/terms",
      },
      "Access update",
      ["Customer <one>"]
    );
    expect(message.senderName).toBe("Studio <North>");
    expect(message.replyTo).toBe("help@studio.example");
    expect(message.html).toContain("Studio &lt;North&gt;");
    expect(message.html).toContain("Customer &lt;one&gt;");
    expect(message.html).toContain("https://studio.example/logo.png");
    expect(message.html).toContain("https://studio.example/privacy");
    expect(message.html).toContain("https://studio.example/terms");
    expect(message.text).toContain("Support: https://studio.example/support");
  });
  it("uses the product default when no approved brand exists", () => {
    expect(renderBrandEmail(defaultEmailBrand, "Invitation", [])).toMatchObject(
      { senderName: "Delulu Social", replyTo: "notify@delulu.social" }
    );
  });
});
