# Cardano Preprod CIP-68 On-Chain Profile Identity

Kalki provides optional CIP-68 on-chain profile NFTs on Cardano Preprod. A user's Neon profile remains their social account and stays gasless for ordinary editing. Minting an on-chain profile associates the profile with an independently verifiable Cardano native-asset pair without claiming global on-chain username uniqueness or human identity verification.

## Asset architecture

Each registered on-chain profile mints exactly two native assets under a single parameterized one-shot Plutus V3 policy (`profile_policy.ak`):

| Role | CIP-67 label | Prefix (hex) | Asset name length | Destination |
|---|---|---|---|---|
| Reference NFT | `100` | `000643b0` | 32 bytes (`4 + 28`) | `profile_metadata.ak` enterprise script address |
| User NFT | `222` | `000de140` | 32 bytes (`4 + 28`) | Owner's verified Preprod payment address |

- **Deterministic length-safe suffix**: `blake2b_224("kalki.profile.v1:" || profile_id)` (28 bytes), where `profile_id` is the profile's stable lowercase public UUID in UTF-8. Combined with the 4-byte CIP-67 label prefix, both asset names are always 32 bytes (Cardano's maximum asset-name length).
- **Transferability**: The label-222 user NFT is a standard transferable Cardano native asset (not soulbound). Transferring it does **not** transfer the Kalki social account; instead, independent verification detects that the registered owner payment credential no longer holds the user NFT and removes the verified badge.

## Cycle-free parameterization strategy

To avoid any cyclic hash dependency between the minting policy and the spending validator:

1. `on-chain/validators/profile_metadata.ak` is **unparameterized**. Its Plutus V3 script hash (`metadata_validator_hash`) and Preprod enterprise script address are fixed once compiled from `on-chain/` to `blueprint/plutus.json`.
2. `on-chain/validators/profile_policy.ak` is parameterized by:
   - `seed_utxo: OutputReference` (one-shot UTxO consumed during minting)
   - `profile_id: ByteArray` (stable UTF-8 Kalki public profile UUID)
   - `owner_pkh: VerificationKeyHash` (28-byte BLAKE2b-224 payment key hash)
   - `metadata_validator_hash: ScriptHash` (28-byte hash of `profile_metadata.spend`)
3. At mint time, `profile_policy` receives its own `policy_id` from the Cardano ledger and locks immutable identity fields `(policy_id, profile_id, owner_pkh, metadata_version = 1)` inside the CIP-68 inline datum `extra` field on the reference NFT output sent to `metadata_validator_hash`.
4. One-shot seed consumption guarantees uniqueness under that derived `policy_id`. Kalki's Neon registry separately enforces at most one active canonical registration per `(profile_id, network_scope)` via the partial unique index `onchain_profiles_active_unique` (`WHERE status <> 'failed'`).

## Official CIP-68 inline datum format

Defined in `on-chain/lib/cip68.ak` as `Cip68ProfileDatum` (`Constr 0 [metadata, version, extra]`):

- `metadata: Pairs<ByteArray, Data>` (Plutus Map) — strictly allowlisted public keys, no duplicates:
  - `name` (required `ByteArray`, 1–128 UTF-8 bytes) — profile display name
  - `profile_id` (required `ByteArray`, must equal `extra.profile_id`) — stable Kalki public profile UUID
  - `username` (required `ByteArray`, 3–24 ASCII bytes) — username snapshot
  - `url` (required `ByteArray`, 8–180 UTF-8 bytes) — Kalki profile URL
  - `metadata_version` (required `Int`, must equal `extra.metadata_version`) — starts at `1`, increments by `1` per update
  - `description` (optional `ByteArray`, <= 280 UTF-8 bytes) — short public bio
  - `avatar_cid` (optional `ByteArray`, <= 128 bytes) — optional public IPFS CID
  - `image` (optional `ByteArray`, <= 140 bytes) — `"ipfs://" || avatar_cid` when an avatar CID is set
- `version: Int` — must equal `1` (official CIP-68 v1 NFT standard).
- `extra: ProfileExtra` (`Constr 0 [policy_id, profile_id, owner_pkh, metadata_version]`) — immutable identity fields separated from mutable public metadata.

Private account data (emails, IP addresses, session tokens, internal user IDs, wallet secrets, payment history) is excluded from on-chain metadata and rejected by the Aiken key allowlist. On-chain metadata is public and historical datums may remain accessible permanently on Cardano.

## Validator invariants

### `profile_policy.ak` (`MintProfile` redeemer only)

- Consumes `seed_utxo`.
- Requires `owner_pkh` in `tx.extra_signatories`.
- Mints exactly `[(label_100 || suffix, 1), (label_222 || suffix, 1)]` under `policy_id` and no other tokens (burning is unsupported in MVP).
- Sends the reference NFT strictly (`has_nft_strict`) with positive ADA, no reference script, and a valid initial CIP-68 inline datum (`metadata_version = 1`) to `address.from_script(metadata_validator_hash)`.
- Sends the user NFT (qty `1`) to an address whose payment credential is `VerificationKey(owner_pkh)`.

### `profile_metadata.ak` (`UpdateMetadata` redeemer only)

- Enforces `list.length(script_inputs) == 1` across `own_address.payment_credential` to prevent double-satisfaction attacks.
- Validates the spent reference UTxO carries strictly `1` of `(extra.policy_id, ref_name)` and a valid CIP-68 inline datum.
- Requires `extra.owner_pkh` signature in `tx.extra_signatories` and forbids minting/burning under `extra.policy_id`.
- Requires current ownership evidence of the matching label-222 user NFT via a consumed owner-controlled input (`payment_credential == VerificationKey(extra.owner_pkh)`).
- Requires returning the matching label-222 user NFT to an address controlled by `extra.owner_pkh`.
- Requires exactly one continuing output at the exact validator address (`own_address`) and no other output carrying the reference NFT (preventing unauthorized withdrawal and ambiguous continuing outputs).
- Preserves reference NFT quantity (`has_nft_strict`), preserves locked lovelace (`>=` spent lovelace), forbids reference scripts, preserves immutable `(policy_id, profile_id, owner_pkh)`, keeps CIP-68 `version == 1`, and increments `metadata_version` by exactly `+1`.

For this MVP, ownership transfer of the validator control, reference NFT withdrawal, and burning are intentionally unsupported.

## Off-chain authorization, building, and independent verification

- Delegated Ed25519 social keys have zero blockchain minting or metadata-update scopes and cannot authorize transactions.
- Every mint or metadata-update preparation requires an authenticated wallet session, exact `APP_ORIGIN`, and a single-use CIP-8 wallet proof from both the verified account identity and the Preprod payment key.
- Transactions are built server-side with MeshJS `TxBuilder` (Plutus V3) and locally UPLC-evaluated with `OfflineEvaluator` against Preprod protocol parameters and Plutus V3 cost models before wallet review.
- A pure-ADA collateral UTxO of at least 2 ADA (5 ADA recommended) is required. Kalki never automatically constructs collateral transactions.
- The browser signs via CIP-30 `signTx(unsigned, true)`; the server verifies the Ed25519 witness against `owner_payment_credential` and the exact unsigned body hash, atomically reserves `submission_uncertain` before broadcast, and merges the witness without altering body bytes. Ambiguous submissions are reconciled against the original transaction hash rather than minting a duplicate.
- Independent verification re-derives `policy_id` and both asset units from the compiled server blueprint and stored seed parameters (never trusting browser-supplied policy IDs or ownership claims), verifies canonical Preprod block confirmation depth, verifies the live reference NFT UTxO and CIP-68 datum, and checks current label-222 holder ownership with a 5-minute freshness window (plus on-demand live verification via `POST /api/v1/profiles/[handle]/identity`). When blockchain data is unavailable or stale, Kalki displays an unverified/stale state and never claims current ownership.

## Deferred features

- **Collectible publications** (CIP-25 one-shot publication NFTs) and **NFT-gated content** are deferred from this milestone to prioritize complete, UPLC-verified CIP-68 profile identity contracts and security verification.
