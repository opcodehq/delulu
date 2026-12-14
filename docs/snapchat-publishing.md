# Snapchat Spotlight

This integration targets the Public Profile returned by [my_profile](https://developers.snap.com/marketing-api/Public-Profile-API/Profiles) for the authorizing Snapchat user. It does not select an organization profile or grant advertising permissions.

## Access request

Follow [Snap’s enrollment instructions](https://developers.snap.com/marketing-api/Public-Profile-API/GetStarted). Create the business OAuth app, register the API callback and request Public Profile allowlisting through the Snap contact. Include the OAuth client ID and the intended use below. Keep the client secret private.

> We want creators to authorize their own Public Profile, select an MP4 video and locale, and schedule a public Spotlight. We check the authorized profile again at delivery and store the resulting Spotlight ID. Please confirm eligibility for profile lookup, encrypted media uploads and Spotlight creation for third-party creators, and provide review and quota requirements.

No request has been submitted. Track the grant and reviewer test separately.

## Configuration and use

Configure SNAPCHAT_CLIENT_ID, SNAPCHAT_CLIENT_SECRET and SNAPCHAT_CALLBACK_URL on the API and publishing worker. Use the public HTTPS callback path `/v1/connections/callback/snapchat`. Verify the credentials and token refresh in a test environment before rollout.

The account picker currently shows Snapchat to administrators. This is a discovery control. The API requires workspace account write permission and accepts `POST /v1/workspaces/{workspaceId}/connections/connect/SNAPCHAT` with an empty JSON object. Redirect the user to the returned URL. The provider scope is `snapchat-profile-api`. After consent, list workspace connections to find the verified profile.

Use one MP4 video, 5 to 300 seconds long, and a description of up to 160 characters. The client defaults to en_US. Set the language and country in channel options or pass `{"platform":"SNAPCHAT","values":{"locale":"fr_CA"}}` as the target settings. The initial implementation limits a file to 280 MiB using 35 bounded 8 MiB reads. The [media API](https://developers.snap.com/marketing-api/Public-Profile-API/ProfileAssetManagement) accepts larger files with larger parts.

CLI commands `post` and `edit` accept `--snapchat-locale fr_CA`. MCP tools `create_post` and `update_post` accept `snapchatLocale`. This option applies to all selected Snapchat targets. Omit it on edit to preserve saved locales. Reviewers see the locale in the approval dialog.

The worker checks the authorized profile, encrypts the video and uploads the parts. After finalization it saves a media ID bound to the profile, account, post, video, description and locale. For up to one hour after finalization a restarted worker can reuse the upload after rechecking the profile. A workspace video's storage key stays the same when its temporary download URLs are renewed. Changing the video, description or locale prevents reuse. An upload from an older worker may require reconciliation if the original URL has already expired. This is a local recovery limit. Snap may reject a container sooner.

Before creating the media container, sending each encrypted part and finalizing the upload, the worker verifies that the attempt, selected revision and connected profile are still active. A disconnect stops subsequent uploads. A part already sent can still arrive.

After uploading, the worker reloads the active connection. If the access token rotated, the replacement token must identify the same Public Profile. Before sending the Spotlight request the worker replaces the finalized upload checkpoint with a submission marker only if the workspace, selected revision, active connection, profile and worker attempt still match. A disconnect after submission cannot recall a request already sent to Snap. The worker can still save an accepted receipt. A restart with only that marker requires reconciliation. A successful response must include a Spotlight ID. The worker records that ID against the approved post, connection, Public Profile and locale before completing the job. If execution stops after this write, a retry can restore the permalink without resubmission. If the provider receipt could not be saved, a successful worker result can restore the permalink only when its ID is valid and the saved submission marker matches the post, connection, profile and locale. Conflicting IDs or incomplete receipts require reconciliation. Provider moderation and visibility can still change. If the response is lost, check the account before attempting a new submission. Upload failures may leave an unused container until expiry.

## Reviewer checks still needed

- Confirm the exact client grant, expiry, rotation behavior, revoked access and reconnect.
- Check profile ownership and account transfer with distinct workspaces.
- Verify a small video and a multipart video, resulting ID, permalink, moderation and published visibility in an authorized test account.
- Check quotas, high latency uploads and the supported regional upload paths. The adapter accepts two-letter regions and verifies the exact profile and media path.
- Keep Stories separate. Snap documents a request acknowledgment for Story writes. Do not use that tracking ID as a Snap ID. Story receipts, remote removal and visibility changes are pending.
