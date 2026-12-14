import {
  type BrandPresentation,
  brandAccentForeground,
} from "@delulu/core/domain/brand";
import { escapeHtml } from "@delulu/core/domain/content-renderer";

// The isolated public origin needs no scripts, session cookies or app assets.
export function welcomePage(
  brand: BrandPresentation,
  signIn: string,
  screen: "welcome" | "connection" | "connection-help"
) {
  const name = escapeHtml(brand.displayName);
  const message = {
    welcome: "Sign in to access your workspaces and plan your content.",
    connection: "Open your workspace to review your connected accounts.",
    "connection-help":
      "If authorization was interrupted, open Connected Accounts in your workspace. Check whether the account is listed before starting a new connection.",
  }[screen];
  const links = [
    ["Support", brand.supportUrl],
    ["Privacy", brand.privacyUrl],
    ["Terms", brand.termsUrl],
  ] as const;
  const logo = brand.logoUrl;
  const dark = brand.darkLogoUrl;
  const image = logo || dark;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Welcome | ${name}</title>
<style>
*{box-sizing:border-box}
body{margin:0;display:grid;place-items:center;min-height:100svh;padding:20px;font:1rem/1.5 system-ui,sans-serif;background:#f6f7fa;color:#191b22}
main{width:min(100%,28rem);min-width:0;border:1px solid #e3e4e8;background:white;border-radius:20px;padding:clamp(22px,5vw,36px);box-shadow:0 8px 36px #11162908}
picture,.mark{display:grid;width:52px;height:52px;place-items:center;border-radius:14px;overflow:hidden}
img{width:100%;height:100%;object-fit:contain}
h1{font-size:1.65rem;line-height:1.2;letter-spacing:-.025em;margin:24px 0 12px;overflow-wrap:anywhere}
p{color:#565b66;margin:0 0 28px}
a{color:inherit;min-height:44px;display:inline-flex;align-items:center;text-underline-offset:4px}
a:focus-visible{outline:3px solid currentColor;outline-offset:4px}
.mark,.login{color:${brandAccentForeground(brand.accentColor)};background:${brand.accentColor};font-weight:600}
.mark{font-size:1.5rem}
.login{justify-content:center;width:100%;border-radius:10px;text-decoration:none;min-height:48px}
.login:focus-visible{outline-color:#3779df}
nav{display:flex;gap:0 18px;flex-wrap:wrap;justify-content:center;font-size:.9rem;margin-top:16px}
nav:empty{display:none}
@media(prefers-color-scheme:dark){body{background:#101114;color:#fafafa}main{background:#1b1c21;border-color:#303238}p{color:#bec1cb}}
</style></head><body><main>
${image ? `<picture>${dark ? `<source media="(prefers-color-scheme:dark)" srcset="${escapeHtml(new URL(dark).href.replaceAll(",", "%2C"))}">` : ""}<img alt="" referrerpolicy="no-referrer" src="${escapeHtml(image)}"></picture>` : `<span aria-hidden="true" class="mark">${escapeHtml(Array.from(brand.displayName)[0] ?? "")}</span>`}
<h1>Welcome to ${name}</h1>
<p>${message}</p>
<a class="login" href="${escapeHtml(signIn)}">${screen === "welcome" ? "Sign in" : "Open workspace"}</a>
<nav>${links.map(([label, url]) => (url ? `<a href="${escapeHtml(url)}" rel="noreferrer">${label}</a>` : "")).join("")}</nav>
</main></body></html>`;
}
