# Guarded upload transport

This transport supports the account quota cutover. Its service consumers own
authorization, reservations, durable upload state and final database commits.
It does not activate agency funding or deploy storage configuration.

## Contract and ownership

- `presignVerifiedPut(key, { contentType, sizeBytes })` signs the content type,
  exact declared length and `If-None-Match: *`. The client forwards the returned
  headers; browser uploads use a known-length Blob/File body. Missing size has
  no hard byte guarantee and is rejected by the new product upload commands.
- The caller generates opaque staging and final keys, pins one source ETag
  under its database lock, and releases locks before calling `sealUpload`.
  Public upload URLs must never be issued for final object keys.
- Sealing reads the pinned source with `If-Match`, streams bounded bytes to
  the final key with `If-None-Match: *`, and verifies final metadata and the
  optional SHA-256. It buffers no whole file. Workers uses FixedLengthStream;
  Node fetch uses a duplex stream with the signed Content-Length.
- The sealed object's fingerprint binds source key, ETag, length, content type
  and expected checksum. A repeated attempt can prove the existing final object
  without creating another one. Network uncertainty keeps the caller's durable
  reservation held until reconciliation.
- `retireUpload` atomically replaces an owned key's payload with a verified
  zero-byte fence. Retain that opaque fence: deleting a key would allow an
  already-issued conditional PUT to recreate it. Purges of new uploads retire
  both staging and final keys, including keys whose writes have not committed.
  Zero-byte fences contain no file payload or original filename.
- Legacy unconditional upload URLs do not gain these guarantees retrospectively.
  Their owning service must quarantine them or wait for the legacy capability
  boundary before claiming a modern sealed upload. No live key rotation or
  deletion is performed by this implementation.

Source-only CopyObject conditions do not provide the destination fence required
for a purge race. This implementation uses conditional PutObject instead. R2
documents its [atomic conditional writes](https://developers.cloudflare.com/r2/reference/consistency/)
and supported [S3 operation headers](https://developers.cloudflare.com/r2/api/s3/api/).

## Acceptance matrix

| Case | Assertion | Layer |
| --- | --- | --- |
| Normal upload | Exact signature headers, encoded keys, final identity and zero staged bytes | Independent Node crypto and scripted storage |
| Response lost | Existing fingerprint resumes without another final write or quota decision | Transport failure injection |
| Concurrent completion | One pinned source converges and the staged key stays retired | Concurrent transport calls |
| Purge during write | Retired final key rejects an already-started sealing PUT | Barrier-synchronized storage race |
| Wrong data | Changed ETag, malformed size, short/oversized stream and checksum mismatch fail | Boundary tests |
| Deletion uncertainty | A rejected retirement cannot claim bytes were released | Boundary tests |
| Runtime | Actual Worker FixedLengthStream sends exact Content-Length and retires staging | Miniflare/workerd with a local storage boundary |
| Redirect | Manual redirect handling rejects every redirect without a second request | Transport test; Worker-compatible fetch mode |
| Product integration | Reservation, row lock, authorization, retry and purge callers use this contract | Owning account/product and cancellation slices |

The Worker test bundles the real transport and executes it in workerd. It caught
and corrected an unsupported fetch redirect mode; manual handling now rejects
redirect responses before reading object metadata or following another origin.
Transport unit coverage includes 31 cases.

These tests simulate the documented object-store boundary. They do not prove
live R2 interoperability, bucket CORS or cache invalidation. Provider-side
configuration and live acceptance remain separate opt-in checks.
