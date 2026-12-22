# Relay payload disk storage

`RELAY_PAYLOAD_STORAGE_MODE=hybrid` enables request and non-stream response spooling. Set
`RELAY_PAYLOAD_STORAGE_DIRECTORY` to an absolute path on a local disk outside application release
directories, owned by the backend account. Restart all workers after changing either setting.
The default mode is `memory`, preserving the existing deployment behavior.

The service creates directories with mode `0700` and files with mode `0600`. On Unix it rejects
directories owned by another account, group/other permissions, symbolic-link paths and tmpfs.
Do not choose `/tmp` without checking its mount: a tmpfs payload still consumes RAM. Windows
deployments must restrict the directory ACL to the backend service account.

Numeric settings use the existing **AI resource protection → Relay and probes** configuration:

| Setting                   | Default | Scope                 |
| ------------------------- | ------- | --------------------- |
| Spill threshold           | 256 KiB | Each payload          |
| Memory payload budget     | 8 MiB   | Each backend process  |
| Disk payload budget       | 512 MiB | Each backend process  |
| Minimum free disk reserve | 2 GiB   | Underlying filesystem |
| Temporary file limit      | 256     | Each backend process  |

Lowering a budget does not remove active payloads. New allocations must fit the current budget.
Multiple PM2 workers each have their own budgets; provision disk for the combined maximum and
leave space for databases, logs and releases. Operating-system page cache is reclaimable RAM;
the payload budget does not bound Node's total RSS, parser state, audit snapshots or compatibility
transformation objects. Existing admission/concurrency controls remain necessary and unchanged.

Ordinary compatible JSON and multipart requests replay immutable bytes through fresh read
streams. Model mapping and stream usage injection edit selected byte ranges, preserving the
rest of the request. Large base64 strings are not assembled for metadata extraction. Content
safety policies, format conversion, ambiguous JSON metadata and Anthropic compatibility retries
retain the bounded full-object processing path when needed. These paths can still temporarily
consume memory proportional to the configured request/response limits.

Non-stream responses finish receiving and validation before success headers are sent. Compatible
responses read usage metadata incrementally and stream the stored bytes to the client. Ordinary
SSE keeps its existing bounded streaming parser. Large audit bodies use explicit truncation
markers; image/binary data and credentials still pass through the existing audit sanitizer.

Disk quota, reserve, file-count and filesystem failures fail closed with HTTP 503 before response
headers; request/response size limits continue to produce HTTP 413. There is no automatic
fallback that retains an oversized payload in memory. A response already underway cannot
change its HTTP status and is terminated if its temporary file becomes unreadable.

Each HTTP request owns its temporary payloads. Success, rejection, timeout and disconnect release
them; readers keep a reference until they close. Every 60 seconds and on startup, cleanup removes
only recognized files from directories whose recorded local process is confirmed dead. Active,
foreign-host and unknown directories are left untouched. Failed deletions remain charged against
the process budget and emit a safe warning. Capture failures log counters without paths or bodies.
`RelayPayloadStore.snapshot()` provides process counters for diagnostics.

For rollback, set mode to `memory` and restart all workers gracefully. Check private spool disk
usage after the old workers exit. Do not manually delete a directory still owned by a live worker.
Enabling the feature does not migrate historic audit data or change Redis coordination.
