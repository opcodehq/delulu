# Farcaster publishing

In Connected Accounts, select Connect Account and choose Farcaster. Enter the API key of the Neynar app that owns your approved signer, plus its signer UUID. Use a dedicated app and review its credit limits before enabling scheduled casts. Delulu stores both values together inside the encrypted connection credential. Keep both private.

For API clients, send the following JSON body to `POST /v1/workspaces/{workspaceId}/connections/farcaster` with `accounts:write` access.

```json
{"apiKey":"<Neynar API key>","signerUuid":"<approved signer UUID>"}
```

The response contains the verified FID as a string. List workspace connections to find its connection ID. Repeating the request for the same FID in this workspace replaces the credential. An existing connection in another workspace causes a conflict. The OAuth redirect flow is unavailable for this provider.

Target that connection in a post with settings such as `{"platform":"FARCASTER","values":{"channelId":"dev"}}`. Omit the channel for a normal cast. This release supports a single cast up to 320 UTF-8 bytes with up to two publicly accessible HTTPS images. These are URL embeds. Use durable URLs that stay accessible to readers.

Before every write, the publisher [looks up the signer](https://docs.neynar.com/reference/lookup-signer) and checks approval and account identity. A [cast request](https://docs.neynar.com/reference/publish-cast) uses a stable idempotency key for the post and connection. Only a successful receipt with the correct author and cast hash confirms delivery. Inspect the account before retrying a missing receipt.

Disconnect in Delulu to stop local use. Revoke the signer separately with the provider. Existing Warpcast credentials need reconnection. Hosted signer enrollment, transfer and automated revocation are pending. Before enabling production, verify the app's access and pricing, revoke a test signer, and check image lifetime, channel permissions and the returned permalink on an authorized test account.
