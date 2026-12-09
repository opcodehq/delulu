# Bind publications to immutable content revisions

Saving authored content appends an immutable revision while scheduled, reviewed and published work retains its selected snapshot and durable target identity. Explicit replacement may rebind only untouched targets, under the same parent-before-target lock order used by review and execution; approval decisions carry the viewed revision identity. This costs additional snapshot storage and compatibility handling, but prevents draft edits or stale approvals from changing an external effect and preserves receipts required for safe recovery.
