# Kalki public publications protocol

## Signed actions

Sign the Part 04 `kalki.social.v1` envelope with a browser-held Ed25519 key. The exact UTF-8 JSON uses RFC 8785 canonicalization for Kalki's I-JSON subset. The envelope includes version `1`, configured environment, stable public actor UUID, delegation UUID, positive decimal sequence string, event type, exact payload, and UTC client timestamp with three fractional digits. The event ID is SHA-256 of the canonical bytes as lowercase hex. The 64-byte signature is lowercase hex. The server stores the canonical string losslessly, along with the signature, sequence and database acceptance time.

| Action and required grant | Exact payload fields |
|---|---|
| `publication.create` | `publicationId`, `content`, `contentWarning`, `attachments` |
| `reply.create` | The creation fields and `parentPublicationId` |
| `publication.edit` | The creation fields and `expectedVersion` |
| `publication.delete` | `publicationId`, `expectedVersion` |

`publicationId` and the parent are lowercase UUIDs. `expectedVersion` starts at 1 and must match the active projection. `contentWarning` uses null when omitted. An attachment contains exactly `mediaId`, `cid`, zero-based contiguous `position`, and nonblank `altText`. The server restricts CIDs to canonical IPFS raw or DAG-PB SHA-256 CIDs. The server resolves stored ownership, CID, validation status, and retention before associating media. URLs and visibility cannot be supplied in signed publication payloads.

Text must contain non-whitespace content or at least one verified attachment. Limits are 2,000 Unicode code points for text, 100 for a warning, four images and 500 code points per image description. The schema rejects invalid Unicode and format/control characters except line feeds and tabs. The canonical payload limit is 24 KiB and the outer JSON request limit is 32 KiB.

A new grant requires an explicit wallet signature and device proof of possession. The v1 grant format and seven-day lifetime remain in use. The original message for profile-only grants stays byte-identical. Publication-capable grants use `Authorize Kalki social publishing`, then a blank line and the canonical claims. Browser approval requests the four actions shown above and `profile.update`; the signed claims remain the authoritative permission list. Old grants still accept only their original scopes. The server rejects wildcards, unknown scopes, and duplicates. A social certificate conveys no financial authority.

## Acceptance and projection

`POST /api/v1/events` requires the Part 03 session cookie and exact trusted Origin. It binds the signed actor to the session's internal user via the profile and verifies the signed scope, environment and origin. A database transaction locks the delegation row shared with revocation and rotation. New events must use exactly the next sequence. A verified byte-identical retry returns the original receipt and performs no writes, including after expiry or revocation. A different event at a reused sequence or any gap returns a conflict. Authorization checks use the database clock, including a recheck after publication projection locks. The client serializes publication writes across compatible browser tabs with Web Locks and recovers sequence conflicts through a fresh device lookup. A lost response uses the originally signed envelope from the tab's session storage.

The transaction appends the event, writes the publication and version/attachment relationships, inserts one `social_outbox` row, and advances the delegation sequence together. Invalid projections roll back every write. Ownership comes from the authenticated profile, not a request field. The transaction updates copies of public state; historical events, versions, and attachment associations are preserved. External media calls occur before ingestion.

Top-level rows have no parent, no root and depth zero. A reply inherits its root from the existing active public parent, with maximum depth ten. Existing parent, root, author, and creation time remain fixed. Replies load in pages of direct children, with an explicit parent card on reply detail pages. Tombstones increment the version and suppress content, warnings and media publicly. A tombstone with a public child remains a neutral thread placeholder. A tombstoned leaf returns 404 in ordinary detail. Tombstoned children with no public descendants of their own are omitted from reply lists. Stored visibility is a separate system field with `public`, `hidden`, and `restricted`; Part 05 grants no visibility mutations.

Home shows only public active top-level rows by `created_at DESC, id DESC`. Profile Posts, Replies, and Media use the same ordering and filter by public author UUID. Direct replies use ascending order. Pages are limited to 20 results and use an unpadded base64url JSON cursor containing the last row's UTC `at` timestamp and `id`. A data-service failure returns API status 503 and shows an unavailable state. The server does not expose historical versions or bulk events through ordinary public routes. Acceptance timestamps are database assertions and carry no Cardano inclusion proof.

## Media custody and cleanup

Part 06 adds quote publications and engagement without changing the existing signed publication formats. Quotes keep an immutable signed reference and render at most one level. See the [social graph protocol](social-graph.md) for quote payloads, block and mute policy, and following activity.

The browser shows a local preview and requests permission to pin publicly before it sends bytes. `POST /api/v1/media/upload` checks exact Origin, signed-in profile and account consistency, and caps requests at six per minute and 32 per day per account. The raw request is buffered up to 4 MiB even without Content-Length. Sharp checks JPEG, PNG, and WebP signatures against MIME, bounds decoding to 4,096 pixels per side and 12 megapixels, and emits an orientation-corrected WebP with source metadata stripped. Pinata receives only those normalized bytes, under an application-assigned name. PostgreSQL stores identifiers, dimensions, size and SHA-256 digest. The configured HTTPS Pinata gateway must return the matching bytes before the upload becomes attachable. Public image requests use Kalki's same-origin media handler, which verifies byte count and digest again and serves fixed WebP MIME with `nosniff`. Gateways are restricted to Pinata's shared hostname and single-label `*.mypinata.cloud` hostnames. Redirects and client-selected remote URLs are refused.

Unattached uploads expire after 24 hours. A subsequent upload marks up to 20 abandoned records per owner as expired under row locks. Attachment creation takes the same media locks. Any reference in any historical version retains the media record. Automatic operations do not unpin public files. For a bounded cleanup pass, run the following on the intended Neon database using your normal administrative SQL client.

```sql
WITH abandoned AS (
  SELECT m.id FROM media m
  WHERE m.expires_at < clock_timestamp()
    AND m.status <> 'expired'
    AND NOT EXISTS (SELECT 1 FROM publication_media pm WHERE pm.media_id = m.id)
  ORDER BY m.expires_at, m.id
  LIMIT 20 FOR UPDATE OF m SKIP LOCKED
)
UPDATE media m SET status = 'expired'
FROM abandoned a WHERE m.id = a.id
RETURNING m.id, m.provider_file_id, m.cid;
```

To remove an expired Pinata pin, temporarily pause uploads, verify that no live record or historical attachment shares its provider ID or CID, and confirm the corresponding application-assigned name in Pinata. Remove the file by that verified provider ID and record the outcome. A failed or interrupted upload with no provider ID can be inspected by its `kalki-<mediaId>.webp` name. Keep database history even after removing the pin. Unpinning or tombstoning cannot remove copies already available elsewhere on IPFS. Keep future private actions and content outside the public ingestion and outbox pipeline.

[Pinata upload reference](https://docs.pinata.cloud/api-reference/endpoint/upload-a-file) · [Pinata file removal reference](https://docs.pinata.cloud/api-reference/endpoint/delete-file-by-id) · [Vercel Functions payload limits](https://vercel.com/docs/functions/limitations)
