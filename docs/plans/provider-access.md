# Provider access register

Opened 2026-12-12. No provider console, approval or production credential was verified in this review. Every entry starts **unknown**. The rows group related research. Record separate decisions for each application, environment, product, scope and operation, including agency-owned apps. Never store secrets, reviewer credentials or tokens here.

## Start now

1. Inventory existing app registrations and owners, production domains, redirect URIs, permitted tenants, business verification, quotas and current scope grants. Check whether third-party clients may use each integration under our proposed model.
2. Prepare common review material. Include product description, public privacy and terms pages, data deletion and revocation paths, support contacts, retention policy, least-privilege scope rationale, reviewer instructions and an isolated test tenant. Check each provider's requirements individually.
3. Identify applications that can start before a demo. For the rest, record walkthroughs as working flows land. Show consent, selection, action, result and disconnect. Record reporting and paid operations separately. Use permitted test assets and paused examples.
4. Have the authorized account owner review submissions and attestations. Track follow-up requests, deadlines, renewal and policy changes. If a provider denies a capability, remove the promise from the dashboard, docs, SDK examples and agent guidance.

## Priority checks

| Provider or program | Access work and evidence |
| --- | --- |
| Instagram, Facebook, Threads, Meta Ads | Inventory each app and use case separately. Map publishing, insights and ads scopes to reviewer-visible flows. Check business verification and advanced access per permission. [Meta App Review](https://developers.facebook.com/docs/app-review/) |
| Google Business Profile | Check project approval, quota and account eligibility early. Verify selected location ownership and API enablement. [Prerequisites](https://developers.google.com/my-business/content/prereqs) |
| Google Ads | Check Cloud project access level, brand verification, manager hierarchy and operation limits. Separate test access from production permissions. [Access levels](https://developers.google.com/google-ads/api/docs/access-levels) |
| YouTube | Check OAuth verification, upload audit status, privacy restrictions, quota and Analytics access independently. [Upload reference](https://developers.google.com/youtube/v3/docs/videos/insert) |
| TikTok | Check Direct Post audit, private visibility limits, domain ownership and separate statistics consent. Test creator handoff separately. [Posting requirements](https://developers.tiktok.com/doc/content-posting-api-get-started/) |
| LinkedIn | Verify member and organization grants, Community Management tier and permitted reporting. Prepare a workflow recording for the requested tier. [Review process](https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review) |
| Snapchat | Establish Public Profile content management and analytics eligibility independently of ad-account access. [Public Profile API](https://developers.snap.com/marketing-api/Public-Profile-API/Introduction) |
| X, Pinterest | Check product access, commercial terms, read/write limits, media upload, boards, analytics and paid API enrollment separately. |
| Bluesky, Farcaster | Check client identity, session or signer lifecycle, host compatibility, quotas and any intermediary provider restrictions. |
| Telegram, Discord, Slack | Verify bot or app installation, channel rights, file permissions, admin restrictions and any distribution review. Exclude inbox scopes. |
| WordPress, Shopify, Wix, Webflow | Check installation model, distribution review, site and content write permissions, selected blog or collection and uninstall behavior. Distinguish hosted and self-hosted WordPress. |
| TikTok Ads, LinkedIn Ads, Pinterest Ads, X Ads, Snapchat Ads | Check marketing program enrollment, partner eligibility, account delegation, test options, reporting, creative and spend permissions for each network. |
| Microsoft, Reddit, Amazon, Apple Ads, The Trade Desk, OpenAI Ads | Verify third-party program availability, geography, contractual restrictions, test accounts, reporting and mutation access before implementation. |

## Record each decision

Maintain a row per application and operation as evidence arrives. Use a restricted evidence link for account-specific details. Assign an engineering owner for the demo and an authorized organization administrator for submissions.

| Provider / app alias / environment | Operation and scope | Owner | Access state | Implementation | Live evidence | Source and checked date | Next action / due |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Instagram Login · registration unknown | Publishing · `instagram_business_basic`, `instagram_business_content_publish` | Unassigned | Unknown | PR 299 requires explicit `includeAutomations` on connect or reconnect to request `instagram_business_manage_messages` and `instagram_business_manage_comments` for existing automations. PRs 295 and 296 cover mixed media and Stories. | None | [Publishing](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/content-publishing/) · 2026-12-12 | Compare default and opt-in grants on reconnect. Demonstrate a single business Story and ordered carousel, then revoke. |
| Instagram Login · registration unknown | Insights · `instagram_business_manage_insights` | Unassigned | Unknown | Requested only with `includeInsights` in the [connection contract](../../packages/contracts/src/workspace.ts). | None | [Authorization source](../../packages/connections/src/platforms/instagram/auth.ts) · 2026-12-12 | Record the additional grant, show a post metric against the receipt and test a denied grant. |
| Facebook Login · registration unknown | Page selection and feed · `public_profile`, `pages_show_list`, `pages_manage_posts`, `business_management` | Unassigned | Unknown | [Current request](../../packages/connections/src/platforms/facebook/auth.ts) omits `pages_read_engagement` listed in the broader Page posts guide. PR 297 blocks private audience requests. | None | [Page posts](https://developers.facebook.com/docs/pages-api/posts/) · 2026-12-12 | Confirm minimal permissions per endpoint. Demonstrate selection among two Pages, loss of content rights and the published Page ID. Check whether business management access is necessary. |
| Facebook Login · registration unknown | Page Reel · additional `publish_video` | Unassigned | Unknown | PR 297 verifies the publishing phase separately from processing. PR 302 tests read-only recovery after losing the finish response. | None | [Reel publishing](https://developers.facebook.com/docs/video-api/guides/reels-publishing/) · 2026-12-12 | Capture upload, finish, processing and final published status for a reviewer-controlled Page. |
| Threads · registration unknown | Publishing · `threads_basic`, `threads_content_publish` | Unassigned | Unknown | [Current request](../../packages/connections/src/platforms/threads/auth.ts). PR 283 covers mixed posts and retry after a partial thread. | None | [Threads API](https://www.postman.com/meta/threads/documentation/dht3nzz/threads-api) · 2026-12-12 | Show ordered replies and media, a denied reconnect and a retry without duplicating earlier segments. |

Access states include unknown, no review required, prerequisite missing, demo required, ready to submit, submitted, approved, restricted, denied and expired. Record precise limits for restricted approvals. Track implementation independently as absent, in progress, locally verified or released. Record live verification date and result separately. An approved application can still lack a customer's grant or destination permission.
