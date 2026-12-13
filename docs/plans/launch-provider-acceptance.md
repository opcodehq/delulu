# Launch provider acceptance matrix

Planning date: 2026-12-07. Q14 confirms the 17 destination families below. Formats and operations below are draft acceptance requirements for review, not implemented availability, a guarantee of provider access, or a frozen promise of every listed advanced option. Current source observations do not establish production readiness.

Read with the [content architecture](content-domain-architecture.md), [capability roadmap](platform-capability-roadmap.md), [white-label plan](white-label-delivery.md) and [parallel execution plan](parallel-agent-delivery.md). Complete each provider as a vertical slice: eligible connection/reconnection, destination selection, authored content/settings, persistence, validation, scheduling, execution, recovery, results and applicable UI/tests. An adapter alone does not close a row.

## Social destinations

| Slice | Destination | Format and consequential-field contract to review | Identity/access distinctions and inspected source |
| --- | --- | --- | --- |
| PV01 | Instagram | Feed image, Reel, supported carousel combinations and Story; caption, alt text, cover, share-to-feed and eligible Trial Reel/other options. | Professional-account and login/grant-specific eligibility. [Publisher](../../packages/connections/src/platforms/instagram/publish.ts) supports images, Reels with feed selection and ordered mixed carousels of up to 20 items in local tests. Story-only delivery uses one uncaptioned image or video on a business account. Set `shareToStory` true with `shareToFeed` and `trialReels` false. Live verification remains open. The opt-in manifest cases are `instagram-story` and `instagram-mixed-carousel`. See [Meta publishing guide](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/content-publishing/). |
| PV02 | Facebook | Page text/link, photos, video/Reel and eligible Story/carousel operations; caption, cover and Page-specific options. | Page target/token and required Page tasks/scopes, not personal-profile publishing. [Publisher](../../packages/connections/src/platforms/facebook/publish.ts) contains feed/photo/video paths; distinguish format-specific operations and replace inappropriate profile-privacy assumptions. |
| PV03 | X | Text/images/video/GIF, ordered thread, reply/quote and eligible Article; alt text, reply policy and eligible advanced options such as polls. | User grant, API entitlement and Article/account eligibility. [Publisher](../../packages/connections/src/platforms/twitter/publish.ts) already includes thread checkpoints and Article draft/publish paths; preserve them rather than rebuilding from an assumed text-only baseline. |
| PV04 | LinkedIn | Text, images, video, documents and supported article/link/poll/reshare operations; author, visibility, alt text, document title and thumbnail where supported. | Member versus organization author and scopes/roles. [Publisher](../../packages/connections/src/platforms/linkedin/publish.ts) has member/org and media paths; propagation and additional operations need end-to-end evidence. |
| PV05 | TikTok | Video and photo carousel; caption/title, cover, privacy, commercial disclosure and interaction controls. Direct Post and inbox handoff must be distinct outcomes. | Fresh creator eligibility, app audit, granted operation and media-origin requirements. [Publisher](../../packages/connections/src/platforms/tiktok/publish.ts) already includes video and photo-carousel paths with durable progress. |
| PV06 | YouTube | Upload one video with title, description, tags, privacy, audience, synthetic content, paid product placement (yes, no or unspecified), optional category and thumbnail. Verify Shorts classification after processing. Playlists and first comments remain outside this flow. | The [publisher](../../packages/connections/src/platforms/youtube/publish.ts) checks channel ownership after refresh and confirms the channel on the video receipt. Verify channel grant, upload audit, quota, actual visibility and thumbnail eligibility with an authorized account. |
| PV07 | Threads | Text/media/carousel and ordered sequence; reply control, alt text and eligible topic/preview/label options. | Grant and advanced-access requirements; first reply is a separate mutation. [Publisher](../../packages/connections/src/platforms/threads/publish.ts) applies the selected reply audience to each post, including resumed segments. Topic and custom link settings apply to the first post. Carousel items carry their own alt text. Verify provider eligibility and labels separately. |
| PV08 | Pinterest | Image/video Pin; explicit board/section, title, description, destination link, alt text and cover. | Account/app access tier and destination authorization. [Publisher](../../packages/connections/src/platforms/pinterest/publish.ts) verifies the selected board and sends the authored link. See [board discovery and delivery](../features/pinterest-publishing.md). Check live collaborator permissions, section membership and ad-only exclusions. |
| PV09 | Bluesky | Text, images, video, threads, [replies and quotes](../features/bluesky-publishing.md), languages, resolved facets, alt text and preview. | The [publisher](../../packages/connections/src/platforms/bluesky/publish.ts) pins post versions and resumes threads. Verify account identity, media processing, rendering, revocation and host eligibility with an authorized account. |
| PV10 | Google Business Profile | Location-specific update/event/offer with supported media, language, CTA, event times and offer terms. | Selected account/location, business-management grant, API-project access and location eligibility. No selected social publisher was found in the inspected registry. Location-media management is a separate operation. |

### Social status notes (audited 2026-12-10)

Evidence: [X create post](https://docs.x.com/x-api/posts/create-post) and [media metadata](https://docs.x.com/x-api/media/create-media-metadata); LinkedIn [Posts](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api), [Post schema](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/post-api-schema), [MultiImage](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api), [Poll](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/poll-post-api) and [little text](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format) (li-lms-2026-11); Bluesky [creating a post](https://bsky.network/docs/bluesky-api/creating-a-post), `app.bsky.*` lexicons in `bluesky-social/atproto` and the [atproto OAuth spec](https://atproto.com/specs/oauth).

**PV03 X · 2026-12-14.** Local tests cover text, media descriptions, thread receipts, quotes, native Articles, first-post polls and five reply audiences. The worker sends the [X poll and reply settings](https://docs.x.com/x-api/posts/create-post) through the installed SDK. A resumed reply keeps its audience without sending another poll. Live checks still need to verify account eligibility, including quotes, Articles, subscriber and verified audiences. Replying to another account’s existing post remains outside this path. The composer retains its four-image limit pending live validation of larger posts.

**PV04 LinkedIn polls** — Local checks cover the [Poll API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/poll-post-api?view=li-lms-2026-07) payload, approval display and receipt recovery. With separate permission, publish an organic test poll as a member and a Page. Verify author, audience, commentary, question, option order and closing time on LinkedIn. Match the remote ID to the receipt. Use a neutral question and avoid collecting individual votes.

**PV04 LinkedIn** — Members can choose public, [signed-in members](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/post-api-schema?view=li-lms-2026-07) or connections-only delivery. Pages require public visibility. A restricted Page draft keeps its audience until an explicit change. Scheduling and delivery both reject restricted Page posts. [LinkedIn MultiImage](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api?view=li-lms-2026-07) supports 2–20 images. The publisher preserves order and optional descriptions. The composer saves document titles separately from descriptions. Authored titles take precedence over legacy alt-text fallbacks for documents and videos. A missing create receipt requires reconciliation.

Member and Page fixtures cover selected thumbnails, ordered multipart transfers and owner checks against the [Videos API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api?view=li-lms-2026-07). An invalid or rejected thumbnail stops publication.

The composer, CLI, MCP and SDKs support the [author’s resharing restriction](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/post-api-schema?view=li-lms-2026-07). Recovery checks the saved choice before reusing a video or confirming a receipt. Older revisions default to no author restriction.

The publisher converts standalone hashtags in plain commentary into [LinkedIn hashtag templates](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format?view=li-lms-2026-07). Local Page and member fixtures verify escaping and Unicode text. After separate live authorization, run the opt-in `linkedin-text` case for each author with distinct run IDs. Inspect the resulting post to confirm that both tags are clickable, that the line break survives and that the issue number and C# stay literal.

[Article cards](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/version/article-ads-integrations?view=li-lms-2026-07) use an authored URL, title and optional description. The optional thumbnail uses the selected image and its alt text. A local Page fixture covers acceptance recovery without an image. A member fixture checks the exact image URN and alternative text.

[Reshares](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api?view=li-lms-2026-07#reshare-a-post) send the selected source in `reshareContext.parent`. Local fixtures check the original link at approval, the member and Page requests, the new receipt identity and restart after acceptance.

For separately authorized member and Page checks, select `linkedin-article`, `linkedin-poll` or `linkedin-reshare` explicitly in `DELULU_LIVE_CASES`. Use a fresh run ID for each author and source. Replace the example URL and URN with an approved destination and an eligible test post. Verify article metadata and destination with and without a thumbnail. For reshares, compare the original, commentary and new ID, then check whether another eligible account can repost when disabled. All three cases are excluded by default.

Live rendering, access and enforcement remain unverified. Use a separate authorized member run of `linkedin-text` with `providerSettings.settings.visibility` set to `LOGGED_IN`. Check the returned post as a signed-in nonconnection and a signed-out visitor. Confirm the audience on LinkedIn before recording success. Native mentions still need implementation assessment.

**PV09 Bluesky update · 2026-12-13.** Local checks cover OAuth session handling, thread checkpoints, image and video embeds, alt text, mention resolution, language tags and existing post references. Reply restrictions are rejected. Local fixtures cover Unicode hashtag facets and authored external cards on the first segment. Confirm card and hashtag rendering with provider access. Check actual MP4 processing and display before advertising video support.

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

## Instagram restart checks

The worker schedules dispatch locally. It records the ordered carousel child IDs before polling videos, then records the final container before polling it. A processing response schedules another check in ten seconds, with up to 60 observations per phase. A restart uses the same IDs only for the original post, connection and profile. A crash during initial container allocation may leave unused containers.

Before sending `media_publish`, the worker saves an in-flight marker. A lost response or a restart with this marker requires reconciliation against the authorized profile. Never infer a public media ID from a container ID. After a successful response, the worker saves the media ID before the optional permalink lookup. A missing permalink can coexist with a confirmed ID.

The [adapter tests](../../packages/connections/src/platforms/instagram/instagram.test.ts) cover mixed media, missing acknowledgements, changed identities and bounded polling. The [worker tests](../../packages/worker/publish-target.integration.test.ts) exercise expired leases with PostgreSQL and mocked HTTP. Live visibility and moderation remain unverified.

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
