# Choose where CMS articles go

Start with a connected site in the intended workspace. Run `delulu --json article sites` or call `list_cms_connections` with `accounts:read`. Use the connection's `id`, check its provider and inspect `ready`, `destination` and `canPublish`. WordPress needs no additional destination selection.

## Discover choices

Both discovery and configuration require `accounts:write`. The following examples use the CLI's selected workspace. Replace the IDs with values returned by the previous step.

```sh
delulu --json article choices "$CONNECTION_ID"
delulu --json article choices "$CONNECTION_ID" --collection-id "$COLLECTION_ID"
```

The second command is for Webflow. Choose a collection on the connected site, then map its field slugs. Use a rich text body, an optional plain or rich text summary and an optional image. Each field must be distinct. The API rejects collections with unmapped required fields.

## Choose Wix categories and tags

Without filters, Wix lists authors. For a page of blog categories or tags, use
`list_cms_destination_choices` with `wixTerms` set to `categories` or `tags`.
The CLI accepts the same values with `--wix-terms`. Read IDs and names from
`terms.items`. Pass a non-null `terms.nextOffset` as `offset` on the next call
(`--offset` in the CLI). Keep the same connection and kind for every page.
The generated TypeScript SDK takes the offset as a query string value.

Save the member on the connection. Choose categories and tags per article
publication with `options.categoryIds` and `options.tagIds`. Omit unused lists.

## Save a selection

With permission to change the connection, supply one JSON object to `delulu --json article configure "$CONNECTION_ID" --file destination.json`. Use `--file -` for stdin.

| Provider | Example destination.json |
| --- | --- |
| Shopify | `{"provider":"shopify","blogId":"gid://shopify/Blog/7","authorName":"Editorial"}` |
| Wix | `{"provider":"wix","memberId":"11111111-2222-4333-8444-555555555555"}` |
| Webflow | `{"provider":"webflow","collectionId":"c0000000000000000000000a","bodyField":"body","summaryField":"teaser","imageField":"cover"}` |

MCP callers pass `connectionId` and optional `collectionId` to `list_cms_destination_choices`. Send `connectionId` and the JSON object as `destination` to `configure_cms_destination`. Both tools accept `workspaceId` within the caller's grant. SDK callers use `cmsConnections.destinationChoices` and `cmsConnections.configureDestination` with path parameters `workspaceId` and `id`.

Check the returned site before scheduling. Saving the selection sends no article. Repeating an identical selection is safe. If a different selection conflicts with a queued, running or uncertain delivery, inspect the receipt first. Wait for completion, cancel a queued delivery with permission, or reconcile an uncertain outcome. A Webflow collection with existing item IDs must remain attached to those items.
