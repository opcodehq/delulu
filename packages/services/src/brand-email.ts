import { escapeHtml } from "@delulu/core/domain/content-renderer";

export interface EmailBrand {
  readonly displayName: string;
  readonly logoUrl: string | null;
  readonly supportUrl: string | null;
  readonly supportEmail: string | null;
  readonly privacyUrl: string | null;
  readonly termsUrl: string | null;
}

export const defaultEmailBrand: EmailBrand = {
  displayName: "Delulu Social",
  logoUrl: null,
  supportUrl: null,
  supportEmail: null,
  privacyUrl: null,
  termsUrl: null,
};

export const renderBrandEmail = (
  brand: EmailBrand,
  title: string,
  lines: readonly string[]
) => {
  const links = [
    ["Support", brand.supportUrl],
    ["Privacy", brand.privacyUrl],
    ["Terms", brand.termsUrl],
  ].filter((entry): entry is [string, string] => Boolean(entry[1]));
  return {
    senderName: brand.displayName,
    replyTo: brand.supportEmail ?? "notify@delulu.social",
    subject: `${brand.displayName}: ${title}`,
    text: [
      title,
      "",
      brand.displayName,
      "",
      ...lines,
      ...links.map(([label, url]) => `${label}: ${url}`),
    ].join("\n"),
    html: `${brand.logoUrl ? `<img src="${escapeHtml(brand.logoUrl)}" alt="${escapeHtml(brand.displayName)}" width="160" />` : ""}<h1>${escapeHtml(title)}</h1><p>${escapeHtml(brand.displayName)}</p>${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}${links.map(([label, url]) => `<p><a href="${escapeHtml(url)}">${label}</a></p>`).join("")}`,
  };
};
