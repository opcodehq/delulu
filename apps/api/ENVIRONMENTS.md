# API environments

Production and staging deploy the same `src/index.ts` from this package.
The default Wrangler configuration targets `delulu-api-next`; `--env staging`
targets `delulu-staging`. Never create a second application for an environment.

```sh
pnpm --filter @delulu/http-api run deploy:staging
pnpm --filter @delulu/http-api exec wrangler secret put WHATSAPP_APP_SECRET --env staging
pnpm --filter @delulu/http-api run deploy
```

Staging secrets remain on the existing Worker. Its WhatsApp callback stays at
`https://delulu-staging.whizzy.workers.dev/v1/providers/whatsapp/webhook`.
`wrangler.legacy.toml` is only a temporary hostname forwarding shim, not another
implementation. Remove it after Meta no longer uses the old callback hostname.

Staging currently has no database, billing, email, or social-publishing
credentials. Do not reuse production Hyperdrive or KV IDs to make tests pass.
Database-backed routes need dedicated staging account/config storage and auth
configuration; webhook messages must use the planned durable ingress instead.
The shared WhatsApp POST route returns 503 until that ingress is implemented.
Use `/live` for process liveness; `/health` retains the existing database
readiness probe and response contract in both environments.


Hosted channel publishing defaults to off. After deploying the verified channel
schema, set `DELULU_CHANNEL_MESSAGES_ENABLED=true` to enable the channel message
and connection routes. Self-hosted deployments enable these routes by default.
Customers supply their own bot token for Telegram channels, groups and forum
topics. Delulu encrypts it with `ENCRYPTION_SECRET`. The agent's platform
`TELEGRAM_BOT_TOKEN` stays separate from publishing credentials.

Article publishing is opt-in on hosted deployments: `DELULU_ARTICLE_PUBLISHING_ENABLED=true`
enables the article/CMS routes after account funding, quota and lifecycle migrations
are deployed and verified together. It defaults to false. Self-hosted deployments
retain their existing article availability. Enabling this flag does not bypass
workspace authorization, funded account entitlement or account quota checks.

WordPress.com, Shopify, Wix and Webflow require provider application credentials.
Missing required values disable the corresponding connect action. Register the
following paths on the dashboard origin for each environment.

| Provider | Variables | Callback path |
| --- | --- | --- |
| WordPress.com | `WORDPRESS_COM_CLIENT_ID`, `WORDPRESS_COM_CLIENT_SECRET`, `WORDPRESS_COM_REDIRECT_URI` | `/articles/wordpress-callback` |
| Shopify | `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`, `SHOPIFY_REDIRECT_URI` | `/articles/shopify-callback` |
| Wix | `WIX_APP_ID`, `WIX_APP_SECRET`, `WIX_REDIRECT_URI`, optional `WIX_SHARE_URL_ID` (unlisted apps) | `/articles/wix-callback` (post-installation URL) |
| Webflow | `WEBFLOW_CLIENT_ID`, `WEBFLOW_CLIENT_SECRET`, `WEBFLOW_REDIRECT_URI` | `/articles/webflow-callback` |

WordPress.com requires the returned site grant to include `posts media users`.
The dashboard binds each callback to the initiating provider, workspace and
state in the same tab. Restart any pending authorization begun before this
dashboard update. Existing connections do not need a new login.

The Shopify app requests `write_content` and must use expiring offline tokens; the
Wix app needs the Manage Blog and Read Members permissions; the Webflow Data Client
needs `cms:read`, `cms:write` and `sites:read`.

The guarded media upload protocol requires declared byte sizes and returned signed
headers. Release the coordinated frontend and client versions before enforcing the
new server command. Missing sizes return 422 with an update/refresh instruction;
old pending uploads must be restarted. Ready legacy assets remain readable.

Google Business Profile publishing reuses `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`
and needs `GOOGLE_BUSINESS_CALLBACK_URL` (`/v1/connections/callback/google_business`)
registered as an authorized redirect URI. The Cloud project must have the Business
Profile APIs (Account Management, Business Information, and the v4 My Business API
for local posts) enabled and approved through Google's Business Profile API access
request; an unapproved project has a 0 QPM quota and connections fail with
`google_business_api_unavailable`. The OAuth consent screen requests
`https://www.googleapis.com/auth/business.manage`. The app's connect option stays
admin-only (`googleBusiness` feature flag) until that approval is in place.

## Workspace completion webhooks

Leave both `DELULU_WEBHOOK_WORKSPACES` (posts) and
`DELULU_ANALYTICS_WEBHOOK_WORKSPACES` (insights) empty to disable completion events. See
[operator enrollment and verification](../../docs/workspace-webhooks.md)
before configuring the workspace allowlist and `DELULU_WEBHOOK_SVIX_TOKEN`.

### Advertising apps

`META_ADS_REDIRECT_URI` and `GOOGLE_ADS_REDIRECT_URI` opt a deployment in to offering its own ad apps, using `FACEBOOK_CLIENT_ID`/`FACEBOOK_CLIENT_SECRET` and `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`. Each value is the dashboard page (`/advertising/meta`, `/advertising/google`) and must be registered with the provider exactly. Apply migration 0050 first. Without a value, only workspaces with their own installed app can connect.

Google Ads API access belongs to the Google Cloud project that owns the OAuth client. No developer token is used.

### Advertising credential cleanup

The Worker cron and the self-hosted Node maintenance loop share the same database leases. Both advertising cleanup jobs default to off. Enable each flag after migration 0050 is applied in the target environment.

| Flag | Job key | Credentials cleared |
| --- | --- | --- |
| `GOOGLE_ADS_CLEANUP=true` | `google-ads-credential-cleanup` | Expired attempts and refresh grants, abandoned exchanges and stalled refresh claims |
| `META_ADS_CLEANUP=true` | `meta-ads-credential-cleanup` | Expired attempts, abandoned exchanges and expired grant tokens |

Each job is eligible every 60 seconds and clears up to 100 attempts and 100 saved credentials per run. Actual frequency depends on the scheduler. Check `maintenance_schedules.last_completed_at` for the corresponding key. A failed run releases the lease with the scheduler's retry delay. Removing a flag stops future cleanup runs. The jobs never contact an advertising provider, enable HTTP routes or change campaigns.
