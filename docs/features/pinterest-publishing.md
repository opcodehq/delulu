# Publish to a Pinterest board

In the composer, open the Pinterest account settings and choose **Browse boards**. Choose a board by name and ID. Use **Browse sections** to choose a section on that board. You can also enter IDs directly. Changing boards clears the previous section. Browsing pages, an empty result or a lookup failure leaves your selection intact.

Add one image or video and an optional destination link. The link is the website readers visit from your Pin. The approval dialog shows the board ID, section and link for the selected revision. A later draft edit leaves the selected revision intact until you explicitly replace it.

Drafts can be incomplete. For review or scheduling, attach one ready workspace image or video to a single segment and select a board. The app accepts titles up to 100 characters and descriptions up to 500 characters.

## CLI

Replace the sample connection, board, section and media IDs with your own. The post command saves a draft.

```sh
delulu pinterest-destinations connection_aaaaaaaaaaaa
delulu pinterest-destinations connection_aaaaaaaaaaaa --board 222
delulu post "A walk through the market" --draft --to connection_aaaaaaaaaaaa \
  --media media_aaaaaaaaaaaa --pinterest-board 222 --pinterest-section 333 \
  --pinterest-link https://example.org/markets
```

Use `--bookmark` with the same connection and board to continue a page. Use the same Pinterest options with `delulu edit`. Use `--clear-pinterest-section` or `--clear-pinterest-link` to remove a saved value.

## API, SDKs and MCP

Read destinations with `accounts:read` on the connected workspace. Supply the connection ID as `id`. Omit `boardId` to list boards. Supply it to list that board’s sections. Read `items` for names and IDs. Pass the opaque `bookmark` back unchanged until it is null. An empty page can still have a bookmark.

| Client | Operation |
| --- | --- |
| HTTP | `GET /v1/workspaces/{workspaceId}/connections/{id}/pinterest-destinations` |
| TypeScript | `connections.pinterestDestinations` with `params` and optional `query` |
| Python | `connections_pinterest_destinations(workspace_id=..., id=..., board_id=...)` |
| MCP | `list_pinterest_destinations` with `id`, optional `workspaceId`, `boardId` and `bookmark` |

For an API or SDK post, send the selected destination on the matching target. Use string IDs to preserve precision.

```json
{
  "platform": "PINTEREST",
  "values": {
    "boardId": "222",
    "boardSectionId": "333",
    "destinationLink": "https://example.org/markets"
  }
}
```

For MCP `create_post` and `update_post`, pass the values object as `pinterest`. Both CLI and MCP apply these options to exactly one Pinterest account. Other platforms keep their own settings. On edit, omit unchanged fields. Pass null to clear a section or destination link.

## Delivery checks

Discovery uses Pinterest’s [board list](https://developers.pinterest.com/docs/api/v5/boards-list/) and [section list](https://developers.pinterest.com/docs/api/v5/board_sections-list/). Delulu filters ad-only boards and checks the board identity again at delivery. For a selected section, it searches that board’s section list before uploading media or creating the Pin. A missing section stops delivery. A temporary lookup failure can be retried. Delulu never substitutes the parent board or another section. A conflicting board or section on a create receipt requires reconciliation before another attempt. Check the Pinterest account before retrying an uncertain creation.

Video processing can resume after an interruption only for the same post, connected profile, board, section and stored video. The worker checks the storage key so renewing a temporary media URL does not interrupt a valid upload. A change of profile during token refresh also stops delivery. If an older upload lacks these details, verify the account and board before retrying.

After Pinterest returns a valid Pin ID, Delulu records it against the selected post, connection, profile, board and section. A restarted worker can restore the permalink from that receipt without uploading again. An upload ID alone never proves the Pin was created. If the worker lost the create response before saving either receipt, check the board before making a new Pin.

Local fixtures exercise these paths. Live OAuth, collaborator permissions, media processing and actual Pin rendering still need authorized verification.
