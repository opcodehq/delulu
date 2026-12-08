# Article publishing implementation

This slice adds a separate article model, CMS connections and immutable publication selections. Social post storage and adapters remain independent. An article revision records the typed document, title and summary; the selected publication records its own destination, options and revision. A saved edit has no remote side effect.

## Acceptance matrix

| Boundary | Required evidence |
| --- | --- |
| Authoring | Empty/populated lists; typed blocks, title and summary round-trip; creation retries deduplicate; stale saves conflict; two concurrent saves produce one revision. |
| Isolation | A connection, image or article from another workspace is rejected; read-only roles cannot author; only owners/admins select remote operations; revoked actor or disconnected connection stops queued execution. |
| Selection | Saving after scheduling preserves the chosen revision; explicit update requires a confirmed remote identity; cancellation before claim sends nothing; retry selects the same failed operation. |
| Provider outcomes | A successful receipt preserves remote identity; rejected writes are safely retryable; response loss is unknown and never automatically resent; stale running executions become unknown; remote status mismatch is visible. |
| Recovery | Cancelled/confirmed-failed creation permits a new selection; unknown outcomes block new creation; reconciliation reads a user-selected remote post and requires matching content/status; update never falls back to create. |
| Connections | Public HTTPS with pinned public IPv4/TLS hostname verification; no redirects or unbounded response; credentials encrypted and absent from views; WordPress.com state is recipient/workspace-bound, expiring and single-use. |
| UI | Real article editor, saved revision selection and history; failure/retry, mobile/light/dark, keyboard and touch targets; workspace switch resets editor state. |

## Runtime and access boundaries

Self-hosted WordPress uses Application Passwords and a DNS-pinned HTTPS transport. It connects to the validated public IPv4 address while verifying the original hostname through TLS SNI. Redirects are never followed. IPv6-only sites are currently unsupported. The Workers runtime does not supply the required pinned transport; its API explicitly reports self-hosted connections unavailable. Do not replace this with an unpinned DNS preflight.

WordPress.com authorization uses a fixed provider origin and a configured application (`WORDPRESS_COM_CLIENT_ID`, `WORDPRESS_COM_CLIENT_SECRET`, `WORDPRESS_COM_REDIRECT_URI`). Register the dashboard's `/articles/wordpress-callback` URL. Missing configuration disables the connect action. Native provider approval and live OAuth/publishing require separately authorized acceptance.

The provider scopes include posts, media and user information for the permission probe. The [official OAuth documentation](https://developer.wordpress.com/docs/api/oauth2/) describes the authorization-code exchange and available scopes. Self-hosted credential behavior follows the [REST authentication documentation](https://developer.wordpress.org/rest-api/using-the-rest-api/authentication/); article mapping follows the [posts reference](https://developer.wordpress.org/rest-api/reference/posts/).

## Deferred release gates

Hosted article creation and CMS/publication mutations are explicitly gated until the account quota integration covers authored articles and canonical CMS connections. An active personal subscription alone does not bypass this gate. Community installations can use the implemented flow. The gate must open only after shared monthly-content and account-capacity accounting has acceptance evidence.

Provider-side media upload, publication approval UI, additional CMS providers, live identity/provider acceptance and a guarded Workers egress adapter remain separate work. Article images reference already-owned ready image assets. Existing subscription, workspace and live membership checks remain authoritative; this slice does not activate unfunded agency billing accounts. The list currently returns the latest 100 articles; full pagination is still required before large-workspace launch.

## Local verification

The candidate passed all 38 repository typecheck tasks before final gate changes; affected API/service/app checks are repeated after those changes. The disposable Postgres suite passed 87 service tests, including 10 new article acceptance cases, then gained an explicit hosted gate case. Twenty-three outbound transport tests cover public-address pinning, TLS hostname options and rejected private/reserved DNS answers. Two HTTP tests verify authentication, typed errors, revision conflicts and unavailable/unsafe connections. Ten desktop/mobile-dark browser cases exercise the real authoring, selection, cancellation, conflict, connection and retry UI. No provider OAuth, publishing, DNS or email side effects ran.
