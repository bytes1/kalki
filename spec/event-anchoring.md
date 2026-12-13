# Cardano Social Event Anchoring and Public Verification

Kalki anchors eligible public signed social activity to Cardano Preprod using deterministic SHA-256 Merkle trees and transaction metadata. Event anchoring provides tamper-evident commitment inclusion proofs without storing full publication text on-chain or altering previously signed event bytes.

## Public and private event boundaries

Only accepted, projection-changing public events from the `social_outbox` / `social_events` log (`projection_changed = true`) with an exportable v1 event type are eligible for batching:

- `publication.create`
- `publication.edit`
- `publication.delete` (tombstone commitment)
- `reply.create`
- `reaction.like`, `reaction.unlike`
- `follow.create`, `follow.delete`
- `repost.create`, `repost.delete`
- `publication.quote`

Never included in anchor batches or manifests:

- Private bookmarks, profile blocks, and profile mutes
- Authentication challenges, sessions, and rate-limit records
- Private payment intents, receipts, and history
- Delegated device private keys, browser-binding hashes, and device labels
- Rejected events and redundant no-change receipts (`projection_changed = false`)

### Historical content and deletion boundary

- Batch manifests (`GET /api/v1/anchors/[batchId]/manifest`) expose **only** SHA-256 event commitments (`eventId`) and leaf hashes (`leafHash`).
- Event verification (`GET /api/v1/events/[eventId]/proof` and `GET /api/v1/posts/[id]/verification`) discloses full canonical event bytes only when the referenced publication is currently active, public, and at its latest visible version (or an active public edge referencing an active public target).
- For deleted (tombstoned), restricted/hidden, or superseded historical versions, Kalki returns `commitmentOnly: true` and `contentDisclosed: false`, allowing commitment and Merkle inclusion verification without republishing deleted or restricted content.

## Merkle tree specification (Protocol v1)

- **Protocol**: `"kalki-anchor"`, version `1`, network `"preprod"`
- **Hash algorithm**: SHA-256 (lowercase 64-character hex encoding)
- **Event commitment**: Existing `eventId = SHA-256(UTF-8(canonicalJson(signedEvent)))` (32 bytes, immutable)
- **Event ordering**: Deterministic ascending `(accepted_at ASC, event_id ASC)` across accepted eligible records
- **Leaf construction**: `SHA-256(0x00 || 32-byte eventId)` (`0x00` domain separator)
- **Internal node construction**: `SHA-256(0x01 || 32-byte leftChild || 32-byte rightChild)` (`0x01` domain separator)
- **Empty tree**: Rejected (batches require `1..100` events)
- **Single-leaf tree**: `merkleRoot = leafHash(eventId_0)`, `siblings = []`
- **Odd-numbered level behavior**: An unpaired trailing node at any level is promoted unchanged to the next level (never duplicated, preventing second-preimage ambiguity)
- **Proof direction encoding**: Ordered list of `{ position: "left" | "right", hash: "<64-hex>" }` from leaf level upward (`position` indicates which side the sibling sits on during concatenation)

### Deterministic test vectors

- Single leaf `E_0 = SHA-256("kalki-test-event-1")`:
  - `leafHash = SHA-256(0x00 || E_0)`
  - `merkleRoot = leafHash`, `siblings = []`
- Three leaves `[E_0, E_1, E_2]` (`E_i = SHA-256("kalki-test-event-" || (i+1))`):
  - `L_0 = SHA-256(0x00 || E_0)`, `L_1 = SHA-256(0x00 || E_1)`, `L_2 = SHA-256(0x00 || E_2)`
  - `N_01 = SHA-256(0x01 || L_0 || L_1)`
  - Level 1 promotes `L_2` unchanged: `[N_01, L_2]`
  - `merkleRoot = SHA-256(0x01 || N_01 || L_2)`

## Batch selection, manifest, and Cardano metadata

- **Batching and locking**: `prepareBatch` takes transaction-scoped PostgreSQL advisory lock `pg_advisory_xact_lock(hashtextextended('kalki.anchor.batch:preprod', 0))`, allows at most one non-terminal batch (`anchor_batches_inflight_unique`), and binds each event uniquely via partial unique index `anchor_batch_events_canonical_event_unique` (`WHERE active`). Confirmed batch membership and leaf ordering are immutable. Unsubmitted expired/cancelled batches release their leaves (`active = false`) without marking anything anchored.
- **Maximum batch size**: Configurable via `ANCHOR_MAX_BATCH_SIZE` (default and ceiling `100` events per batch).
- **Portable batch manifest**: Canonical RFC 8785 JSON (`{ protocol, version, network, batchId, hashAlgorithm, merkleRoot, eventCount, previousBatchRoot, leaves }`) hashed with SHA-256 (`manifestDigest`).
- **Cardano transaction metadata**:
  - **Metadata label**: `4219707` (documented Kalki MVP application label outside reserved CIP labels; not an officially registered Cardano CIP standard).
  - **Payload schema** (all strings <= 64 bytes): `{ p: "kalki-anchor", v: 1, n: "preprod", b: <batchId>, c: <eventCount>, r: <merkleRoot>, m: <manifestDigest>, prev: <previousBatchRoot | "none"> }`.
  - Built via MeshJS `TxBuilder` with valid Preprod input/output, minimum ADA, change output, and validity bounds, and signed by the operator CIP-30 wallet without altering auxiliary metadata.

## Operator authorization and trust model

- **Server-side allowlist**: `ANCHOR_OPERATOR_CREDENTIALS` lists authorized 56-hex BLAKE2b-224 payment credential hashes. If unset or empty, all administrative anchoring endpoints fail closed (`403 OPERATOR_UNAUTHORIZED`).
- **Wallet-only signing**: Operator private keys/mnemonics are never stored in Neon or `.env`. Delegated social Ed25519 keys cannot authorize anchor transactions.
- **Submission lifecycle**: Reserves `submission_uncertain` after verifying the operator Ed25519 witness against the bound body hash before broadcast, reconciles the original hash on ambiguous submissions, and verifies canonical Preprod inclusion (`>= CARDANO_CONFIRMATIONS` blocks), metadata label `4219707` fields, and authorized operator input credentials before marking `confirmed`.
- **Trust & decentralization limitations**:
  - Kalki selects and batches accepted public events; the initial operator can delay or omit events prior to batch confirmation.
  - A Merkle proof confirms batch commitment inclusion, **not** that an event is the latest publication version (later edits remain unanchored until included in a new batch).
  - Cardano inclusion proves existence after transaction submission, not the exact original client creation timestamp or whether acceptance occurred before a subsequent device key revocation.
