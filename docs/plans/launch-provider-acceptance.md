# Launch provider acceptance matrix

Planning date: 2026-12-07. Q14 confirms the 17 destination families below. Formats and operations below are draft acceptance requirements for review, not implemented availability, a guarantee of provider access, or a frozen promise of every listed advanced option. Current source observations do not establish production readiness.

Read with the [content architecture](content-domain-architecture.md), [capability roadmap](platform-capability-roadmap.md), [white-label plan](white-label-delivery.md) and [parallel execution plan](parallel-agent-delivery.md). Complete each provider as a vertical slice: eligible connection/reconnection, destination selection, authored content/settings, persistence, validation, scheduling, execution, recovery, results and applicable UI/tests. An adapter alone does not close a row.

## Social destinations

| Slice | Destination | Format and consequential-field contract to review | Identity/access distinctions and inspected source |
| --- | --- | --- | --- |
| PV01 | Instagram | Feed image, Reel, supported carousel combinations and Story; caption, alt text, cover, share-to-feed and eligible Trial Reel/other options. | Professional-account and login/grant-specific eligibility. [Publisher](../../packages/connections/src/platforms/instagram/publish.ts) contains image/Reel/image-carousel paths; Story and mixed-carousel requirements need completion. Audit hardcoded share-to-feed. |
| PV02 | Facebook | Page text/link, photos, video/Reel and eligible Story/carousel operations; caption, cover and Page-specific options. | Page target/token and required Page tasks/scopes, not personal-profile publishing. [Publisher](../../packages/connections/src/platforms/facebook/publish.ts) contains feed/photo/video paths; distinguish format-specific operations and replace inappropriate profile-privacy assumptions. |
| PV03 | X | Text/images/video/GIF, ordered thread, reply/quote and eligible Article; alt text, reply policy and eligible advanced options such as polls. | User grant, API entitlement and Article/account eligibility. [Publisher](../../packages/connections/src/platforms/twitter/publish.ts) already includes thread checkpoints and Article draft/publish paths; preserve them rather than rebuilding from an assumed text-only baseline. |
| PV04 | LinkedIn | Text, images, video, documents and supported article/link/poll/reshare operations; author, visibility, alt text, document title and thumbnail where supported. | Member versus organization author and scopes/roles. [Publisher](../../packages/connections/src/platforms/linkedin/publish.ts) has member/org and media paths; propagation and additional operations need end-to-end evidence. |
| PV05 | TikTok | Video and photo carousel; caption/title, cover, privacy, commercial disclosure and interaction controls. Direct Post and inbox handoff must be distinct outcomes. | Fresh creator eligibility, app audit, granted operation and media-origin requirements. [Publisher](../../packages/connections/src/platforms/tiktok/publish.ts) already includes video and photo-carousel paths with durable progress. |
| PV06 | YouTube | Video and eligible Shorts classification; separate title/description/tags, privacy, kids/disclosure fields and thumbnail; review category/playlist/first-comment scope explicitly. | Channel grant, upload quota and access eligibility. [Publisher](../../packages/connections/src/platforms/youtube/publish.ts) contains resumable upload; title/tags storage mapping, hardcoded category and unconsumed options need resolution. |
| PV07 | Threads | Text/media/carousel and ordered sequence; reply control, alt text and eligible topic/preview/label options. | Grant and advanced-access requirements; first reply is a separate mutation. [Publisher](../../packages/connections/src/platforms/threads/publish.ts) has sequence/media paths; verify complete setting propagation and partial-progress recovery. |
| PV08 | Pinterest | Image/video Pin; explicit board/section, title, description, destination link, alt text and cover. | Account/app access tier and destination authorization. [Publisher](../../packages/connections/src/platforms/pinterest/publish.ts) currently chooses the first board; preserve chosen board and do not substitute an asset URL for an authored destination link. |
| PV09 | Bluesky | Text/images/video, threads, reply/quote, languages, resolved facets, alt text and preview. | DID/PDS identity and a complete OAuth/session lifecycle. [Auth](../../packages/connections/src/platforms/bluesky/auth.ts) and [publisher](../../packages/connections/src/platforms/bluesky/publish.ts) need OAuth/PKCE, token/session, video and mention-DID completion. Source registration does not establish a working connection. |
| PV10 | Google Business Profile | Location-specific update/event/offer with supported media, language, CTA, event times and offer terms. | Selected account/location, business-management grant, API-project access and location eligibility. No selected social publisher was found in the inspected registry. Location-media management is a separate operation. |

## Channel publishing

| Slice | Destination | Format and consequential-field contract to review | Identity/access distinctions and inspected source |
| --- | --- | --- | --- |
| PV11 | Telegram | Text, photo/video/document and album; formatting/entities, preview, notification policy and eligible topic/button options. | Bot grant plus channel/chat destination and actual send/admin permission. Existing agent messaging is not a general content publisher. |
| PV12 | Discord | Channel message and attachments/embeds; review polls, forum/thread posts and announcement crosspost individually. Include mention policy and applicable forum title/tags. | Bot installation versus webhook identity; guild/channel/thread permissions. No general publishing adapter found. Customer DMs/inbox ingestion are separate scope. |
| PV13 | Slack | Channel message, thread reply, supported formatting/blocks and file upload; explicit unfurl and identity controls. | Workspace installation, channel membership and operation scopes; private-channel access is distinct. No general publishing adapter found. |

## Article/CMS publishing

| Slice | Destination | Format and consequential-field contract to review | Identity/access distinctions and inspected source |
| --- | --- | --- | --- |
| PV14 | WordPress | Article title/body/excerpt, slug, author, featured media, tags/categories and supported metadata/status; distinct publish/update/unpublish/trash/delete behavior. | WordPress.com OAuth and self-hosted REST/application-password installations are separate connector variants. Discover site capabilities/author rights and timezone. No article connector found. |
| PV15 | Shopify | Blog article body, title, author, summary, handle, featured image/alt text, tags and supported metadata. | Shop installation plus selected blog and required content grant; pin API version. No article connector found. Commerce is later scope. |
| PV16 | Wix | Blog rich content, title, author/member, excerpt, cover, categories/tags, slug and supported SEO fields. | Site installation and Blog permissions; preserve draft versus live identities, validate referenced categories and required member/author. No article connector found. |
| PV17 | Webflow | CMS collection item with mapped title/slug, rich body, images and reference fields; staged versus published lifecycle. | Site/collection/locale and CMS write rights. Collection schema mapping is required; an article is not a fixed universal CMS field layout. No connector found. |

The inspected [social enum](../../packages/core/src/publishing/post.ts) and [publisher registry](../../packages/connections/src/publish-registry.ts) cover nine selected social families plus Farcaster. Preserve existing behavior outside the launch commitment. Eight selected families require new publishing paths, and the existing nine require completion/acceptance rather than assumed readiness.

## Required operation matrix per row

For each provider, record separately: create draft where available, create/publish, processing/status, update, delete/trash, unpublish, cancel schedule and reconcile uncertain outcome. Assign each operation `supported`, `access-gated`, `unsupported` or `unverified`, including evidence/date and account/grant conditions. These are operation eligibility values, not execution statuses.

The existing [publisher interface](../../packages/connections/src/types.ts) exposes publication; registered publishers do not establish remote update/delete support. Local draft editing/deletion must not masquerade as a remote mutation. Respect provider editing windows, authorship rules, permitted field subsets and staged/live distinctions. Where remote editing is unsupported, an explicit update request must return that result rather than creating a replacement publication.

Scheduling must declare `local_dispatch` versus `provider_native` per operation. Existing durable local scheduling is the default proposal; provider-native scheduling is a separate capability with its own remote receipt, cancellation and reconciliation. Native dates do not justify implementing two independent schedulers for the same publication. Do not assume native scheduling for every CMS.

Each row's acceptance evidence must include:

1. Required format/settings survive editor → API → storage → reload → selected revision → worker → provider request without silent loss.
2. Grant, account and destination are separate identities; selected destination and assets belong to the authorized workspace. Reconnection preserves intended identity.
3. Eligibility/limits are checked at scheduling and again where execution-time changes matter. Current limits require dated provider evidence rather than copying an old constant.
4. Upload/container IDs, individual thread/album receipts and final publication identities are persisted. Accepted upload/draft creation is not reported as a publicly published result.
5. Partial success, provider timeout, revoked permission, expired token, duplicate execution and restart have defined recovery; confirmed or uncertain external effects are not blindly repeated.
6. Q12/Q13 revision rules hold: edits do not replace approved/scheduled content automatically; remote updates require an explicit supported operation and destination-level results.
7. Default plus two agency brands remain isolated across UI, assets, links, grants, async work and billing context.

Provider app approval, entitled accounts and actual permitted access are separate live gates. Unavailable operations stay explicit; passing mocked requests is not live acceptance. Follow the repository [testing requirements](../TESTING.md).

## Primary-source checkpoints

These support provider-contract research; implementation must pin exact operation docs/version and recheck relevant constraints before freezing a format row.

- Social: [Threads](https://developers.facebook.com/documentation/threads/posts), [TikTok photo posting](https://developers.tiktok.com/docs/en/content-posting-api-reference-photo-post), [TikTok publishing UX](https://developers.tiktok.com/docs/en/content-sharing-guidelines), [LinkedIn Posts](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api), [X create post](https://docs.x.com/x-api/posts/create-post), [Pinterest access](https://developers.pinterest.com/docs/key-concepts/access-tiers/), [Business Profile prerequisites](https://developers.google.com/my-business/content/prereqs), [YouTube videos](https://developers.google.com/youtube/data/reference/rest/v3/videos).
- Channels: [Telegram Bot API](https://core.telegram.org/bots/api), [Discord messages](https://docs.discord.com/developers/resources/message), [Slack scheduling](https://docs.slack.dev/reference/methods/chat.scheduleMessage/).
- Articles: [WordPress posts](https://developer.wordpress.org/rest-api/reference/posts/), [Shopify article creation](https://shopify.dev/docs/api/admin-graphql/latest/mutations/articleCreate), [Wix drafts](https://dev.wix.com/docs/api-reference/business-solutions/blog/draft-posts/create-draft-post), [Webflow staged CMS items](https://developers.webflow.com/data/reference/cms/collection-items/staged-items/create-item).

Next contract review must resolve which advanced fields/operations are launch promises, which need provider-access proof and which remain unavailable. The accepted provider list does not automatically approve every speculative advanced field above.

## Channel messaging implementation status (2026-12-10)

Channel messages are their own content kind ([service](../../packages/services/src/channel-messages.ts), migration `0045_channel_messages`): draft, immutable revision, then one delivery row per destination and operation. Hosted deployments keep the routes off unless `DELULU_CHANNEL_MESSAGES_ENABLED=true`. Only owners and administrators send or edit (the same `publishDirect` rule as articles); the post review flow is bound to `post_reviews` and post content fingerprints, so it is not applied to channel messages yet.

Delivery outcomes: the `running` intent is committed before each single provider write. A delivery found `running` again (crash, eviction, stale for two minutes) becomes `unknown` and is never repeated automatically. `failed` always means the provider definitely did not apply the operation; only that state can be retried. A definite rate limit is re-queued automatically up to three attempts. Unknown outcomes are resolved by an operator ("applied" with the message ID, or "not applied", which allows a retry).

| PV11 Telegram operation | Eligibility | Notes |
| --- | --- | --- |
| Create/publish text, photo, MP4 video, PDF/ZIP/GIF document, album (2–10) | supported (fixture-verified) | Media is fetched by Telegram from the public media URL: photos ≤5 MB, other files ≤20 MB. Albums cannot mix documents with photos/videos. Caption ≤1024 with attachments, text ≤4096. Formatting is sent as entities, not parse mode. |
| Options: link preview off, silent, forum topic, reply to a sent channel message | supported (fixture-verified) | Reply resolves to the referenced message's confirmed remote ID per destination. |
| Destination verification | supported | `getChat` + `getChatMember`: channel requires administrator with `can_post_messages`; groups require permission to send. Private chats are rejected. |
| Update | supported for text/caption | Explicit edit operation; attachment or reply changes are rejected rather than resent. |
| Scheduling | `local_dispatch` | Durable job runtime; cancel before start. |
| Delete, buttons, native scheduling | unsupported in this release | Not implemented. |
| Reconcile uncertain outcome | operator resolution | The Bot API has no read-back of a sent message. |

PV12 Discord and PV13 Slack are not implemented. Each would add a `ChannelProvider` literal, a migration extending the `channel_connections.provider` check, its own connect flow (bot installation or webhook; Slack workspace installation and channel membership) and one `ChannelDeliveryAdapter` ([interface](../../packages/services/src/channel-delivery.ts)) whose send and edit are each exactly one provider write. Slack file upload v2 is a three-step flow (get upload URL, upload, complete with channel share), so its intent recording must cover the completion call that posts the message.
