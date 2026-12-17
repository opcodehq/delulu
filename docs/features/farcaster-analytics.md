# Farcaster workspace analytics

Choose Farcaster in Analytics or pass the connection ID to `analytics.insights`, the MCP tool `get_insights` or the CLI. The caller needs `stats:read` in the workspace.

```sh
delulu insights "$CONNECTION_ID" --days 7 --csv farcaster.csv
```

The report compares two completed UTC periods. Each samples up to 25 recent casts with an unambiguous delivery receipt in this workspace. The current ranking shows up to ten casts. A cast's lifetime likes, replies and recasts count toward the day the workspace delivered it. Older casts have had longer to collect interactions. The chart cannot tell you when people interacted.

A missing cast or counter makes its day's total unavailable. When the sample is capped, days through the first omitted delivery are unavailable too. Incomplete periods have no total or percentage comparison. Days without deliveries count as zero in a populated period. An entirely empty period has no data. Views, reach and follower growth are unavailable.

Reports stay fresh for one hour. A change to the selected deliveries invalidates the cache. On refresh, each populated period requires an [approved signer](https://docs.neynar.com/reference/lookup-signer) for the connected account. The [bulk cast lookup](https://docs.neynar.com/reference/fetch-bulk-casts) uses the customer's Neynar key. A transient outage may return a retained report marked stale. A revoked signer or an unexpected author blocks the refresh and stale fallback. A fresh cache hit does not recheck the signer.

Local tests simulate Neynar. Verify access, usage costs and counts with an authorized account before rollout.
