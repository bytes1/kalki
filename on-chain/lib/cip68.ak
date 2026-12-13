use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, blake2b_224}
use aiken/primitive/bytearray
use cardano/assets.{AssetName, PolicyId}

/// Official CIP-68 schema version for NFT metadata (label 222 / reference 100).
pub const cip68_version: Int = 1

/// CIP-67 label 100 prefix (reference NFT).
pub const label_100: ByteArray = #"000643b0"

/// CIP-67 label 222 prefix (user NFT).
pub const label_222: ByteArray = #"000de140"

/// Domain separator used to derive a deterministic 28-byte asset-name suffix
/// from a stable Kalki public profile ID. 4-byte label + 28-byte digest = 32 bytes.
pub const profile_suffix_domain: ByteArray = "kalki.profile.v1:"

/// Immutable identity fields and monotonic metadata version stored in CIP-68 `extra`.
pub type ProfileExtra {
  policy_id: PolicyId,
  profile_id: ByteArray,
  owner_pkh: VerificationKeyHash,
  metadata_version: Int,
}

/// Official CIP-68 inline datum structure:
/// Constr 0 [metadata: Map<ByteArray, Data>, version: Int, extra: ProfileExtra].
pub type Cip68ProfileDatum {
  metadata: Pairs<ByteArray, Data>,
  version: Int,
  extra: ProfileExtra,
}

/// Derive the deterministic, length-safe 28-byte suffix for a Kalki profile ID.
pub fn profile_asset_suffix(profile_id: ByteArray) -> ByteArray {
  blake2b_224(bytearray.concat(profile_suffix_domain, profile_id))
}

/// CIP-67 label 100 reference NFT asset name (32 bytes total).
pub fn reference_asset_name(profile_id: ByteArray) -> AssetName {
  bytearray.concat(label_100, profile_asset_suffix(profile_id))
}

/// CIP-67 label 222 user NFT asset name (32 bytes total).
pub fn user_asset_name(profile_id: ByteArray) -> AssetName {
  bytearray.concat(label_222, profile_asset_suffix(profile_id))
}

fn validate_entries(
  entries: Pairs<ByteArray, Data>,
  expected_profile_id: ByteArray,
  expected_metadata_version: Int,
  seen: List<ByteArray>,
  has_name: Bool,
  has_profile_id: Bool,
  has_username: Bool,
  has_url: Bool,
  has_meta_ver: Bool,
) -> Bool {
  when entries is {
    [] -> and {
        has_name,
        has_profile_id,
        has_username,
        has_url,
        has_meta_ver,
      }
    [Pair(key, value), ..rest] ->
      if list.has(seen, key) {
        False
      } else {
        let next_seen = [key, ..seen]
        if key == "name" {
          expect v: ByteArray = value
          let len = bytearray.length(v)
          len >= 1 && len <= 128 && validate_entries(
            rest,
            expected_profile_id,
            expected_metadata_version,
            next_seen,
            True,
            has_profile_id,
            has_username,
            has_url,
            has_meta_ver,
          )
        } else if key == "profile_id" {
          expect v: ByteArray = value
          v == expected_profile_id && validate_entries(
            rest,
            expected_profile_id,
            expected_metadata_version,
            next_seen,
            has_name,
            True,
            has_username,
            has_url,
            has_meta_ver,
          )
        } else if key == "username" {
          expect v: ByteArray = value
          let len = bytearray.length(v)
          len >= 3 && len <= 24 && validate_entries(
            rest,
            expected_profile_id,
            expected_metadata_version,
            next_seen,
            has_name,
            has_profile_id,
            True,
            has_url,
            has_meta_ver,
          )
        } else if key == "url" {
          expect v: ByteArray = value
          let len = bytearray.length(v)
          len >= 8 && len <= 180 && validate_entries(
            rest,
            expected_profile_id,
            expected_metadata_version,
            next_seen,
            has_name,
            has_profile_id,
            has_username,
            True,
            has_meta_ver,
          )
        } else if key == "metadata_version" {
          expect v: Int = value
          v == expected_metadata_version && validate_entries(
            rest,
            expected_profile_id,
            expected_metadata_version,
            next_seen,
            has_name,
            has_profile_id,
            has_username,
            has_url,
            True,
          )
        } else if key == "description" {
          expect v: ByteArray = value
          let len = bytearray.length(v)
          len <= 280 && validate_entries(
            rest,
            expected_profile_id,
            expected_metadata_version,
            next_seen,
            has_name,
            has_profile_id,
            has_username,
            has_url,
            has_meta_ver,
          )
        } else if key == "image" {
          expect v: ByteArray = value
          let len = bytearray.length(v)
          len >= 1 && len <= 140 && validate_entries(
            rest,
            expected_profile_id,
            expected_metadata_version,
            next_seen,
            has_name,
            has_profile_id,
            has_username,
            has_url,
            has_meta_ver,
          )
        } else if key == "avatar_cid" {
          expect v: ByteArray = value
          let len = bytearray.length(v)
          len >= 1 && len <= 128 && validate_entries(
            rest,
            expected_profile_id,
            expected_metadata_version,
            next_seen,
            has_name,
            has_profile_id,
            has_username,
            has_url,
            has_meta_ver,
          )
        } else {
          False
        }
      }
  }
}

/// Validate the CIP-68 datum format, immutable identity fields, monotonic
/// metadata version, and allowlisted public metadata entries.
pub fn valid_profile_datum(
  datum: Cip68ProfileDatum,
  expected_policy_id: PolicyId,
  expected_profile_id: ByteArray,
  expected_owner_pkh: VerificationKeyHash,
  expected_metadata_version: Int,
) -> Bool {
  and {
    datum.version == cip68_version,
    expected_metadata_version >= 1,
    bytearray.length(expected_profile_id) >= 1,
    bytearray.length(expected_profile_id) <= 64,
    datum.extra.policy_id == expected_policy_id,
    datum.extra.profile_id == expected_profile_id,
    datum.extra.owner_pkh == expected_owner_pkh,
    datum.extra.metadata_version == expected_metadata_version,
    validate_entries(
      datum.metadata,
      expected_profile_id,
      expected_metadata_version,
      [],
      False,
      False,
      False,
      False,
      False,
    ),
  }
}
