use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/primitive/bytearray
use cardano/address.{VerificationKey}
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder}
use cip68.{Cip68ProfileDatum, ProfileExtra}

/// Redeemer for the one-shot CIP-68 profile minting policy.
/// Burning is intentionally unsupported in this MVP.
pub type ProfileMintAction {
  MintProfile
}

/// Parameterized one-shot CIP-68 profile minting policy.
///
/// Strategy (cycle-free):
/// - `profile_metadata` is unparameterized, giving a single deterministic
///   `metadata_validator_hash` before any profile policy is derived.
/// - `profile_policy` binds `(seed_utxo, profile_id, owner_pkh, metadata_validator_hash)`.
/// - At mint time, `profile_policy` locks immutable identity fields (including its
///   own `policy_id`) inside the CIP-68 inline datum `extra` at `metadata_validator_hash`.
validator profile_policy(
  seed_utxo: OutputReference,
  profile_id: ByteArray,
  owner_pkh: VerificationKeyHash,
  metadata_validator_hash: ScriptHash,
) {
  mint(redeemer: ProfileMintAction, policy_id: PolicyId, tx: Transaction) {
    let MintProfile = redeemer
    let Transaction { inputs, outputs, mint, extra_signatories, .. } = tx

    let valid_params = and {
        bytearray.length(profile_id) >= 1,
        bytearray.length(profile_id) <= 64,
        bytearray.length(owner_pkh) == 28,
        bytearray.length(metadata_validator_hash) == 28,
      }

    let consumes_seed =
      list.any(inputs, fn(input) { input.output_reference == seed_utxo })

    let owner_signed = list.has(extra_signatories, owner_pkh)

    let ref_name = cip68.reference_asset_name(profile_id)
    let user_name = cip68.user_asset_name(profile_id)

    // CIP-67 label 100 (#"000643b0") always sorts before label 222 (#"000de140").
    let minted_tokens =
      mint
        |> assets.tokens(policy_id)
        |> dict.to_pairs()
    let valid_mint =
      minted_tokens == [Pair(ref_name, 1), Pair(user_name, 1)]

    let expected_script_address = address.from_script(metadata_validator_hash)
    let ref_outputs =
      list.filter(
        outputs,
        fn(out) { assets.quantity_of(out.value, policy_id, ref_name) > 0 },
      )
    let valid_ref_output =
      when ref_outputs is {
        [ref_out] ->
          when ref_out.datum is {
            InlineDatum(raw_datum) -> {
              expect datum: Cip68ProfileDatum = raw_datum
              and {
                ref_out.address == expected_script_address,
                ref_out.reference_script == None,
                assets.has_nft_strict(ref_out.value, policy_id, ref_name),
                assets.lovelace_of(ref_out.value) > 0,
                cip68.valid_profile_datum(
                  datum,
                  policy_id,
                  profile_id,
                  owner_pkh,
                  1,
                ),
              }
            }
            _ -> False
          }
        _ -> False
      }

    let user_outputs =
      list.filter(
        outputs,
        fn(out) { assets.quantity_of(out.value, policy_id, user_name) > 0 },
      )
    let valid_user_output =
      when user_outputs is {
        [user_out] -> and {
            user_out.address.payment_credential == VerificationKey(owner_pkh),
            assets.quantity_of(user_out.value, policy_id, user_name) == 1,
          }
        _ -> False
      }

    and {
      valid_params,
      consumes_seed,
      owner_signed,
      valid_mint,
      valid_ref_output,
      valid_user_output,
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------

const test_profile_id: ByteArray = "550e8400-e29b-41d4-a716-446655440000"

const test_policy: PolicyId =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const test_owner_pkh: VerificationKeyHash =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const test_other_pkh: VerificationKeyHash =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const test_validator_hash: ScriptHash =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const test_wrong_validator_hash: ScriptHash =
  #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

fn seed_ref(idx: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"1111111111111111111111111111111111111111111111111111111111111111",
    output_index: idx,
  }
}

fn valid_metadata_pairs(
  profile_id: ByteArray,
  meta_ver: Int,
) -> Pairs<ByteArray, Data> {
  let name_d: Data = "Alice"
  let id_d: Data = profile_id
  let user_d: Data = "alice"
  let url_d: Data = "https://kalki.example/u/alice"
  let ver_d: Data = meta_ver
  let desc_d: Data = "Cardano builder"
  [
    Pair("description", desc_d),
    Pair("metadata_version", ver_d),
    Pair("name", name_d),
    Pair("profile_id", id_d),
    Pair("url", url_d),
    Pair("username", user_d),
  ]
}

fn valid_initial_datum() -> Cip68ProfileDatum {
  Cip68ProfileDatum {
    metadata: valid_metadata_pairs(test_profile_id, 1),
    version: 1,
    extra: ProfileExtra {
      policy_id: test_policy,
      profile_id: test_profile_id,
      owner_pkh: test_owner_pkh,
      metadata_version: 1,
    },
  }
}

fn valid_mint_tx() -> Transaction {
  let ref_name = cip68.reference_asset_name(test_profile_id)
  let user_name = cip68.user_asset_name(test_profile_id)
  let ref_value =
    assets.from_lovelace(2_000_000) |> assets.add(test_policy, ref_name, 1)
  let user_value =
    assets.from_lovelace(2_000_000) |> assets.add(test_policy, user_name, 1)
  let minted =
    assets.from_asset(test_policy, ref_name, 1)
      |> assets.add(test_policy, user_name, 1)
  let seed_input =
    Input {
      output_reference: seed_ref(0),
      output: Output {
        address: address.from_verification_key(test_owner_pkh),
        value: assets.from_lovelace(10_000_000),
        datum: NoDatum,
        reference_script: None,
      },
    }
  let datum_data: Data = valid_initial_datum()
  Transaction {
    ..placeholder,
    inputs: [seed_input],
    outputs: [
      Output {
        address: address.from_script(test_validator_hash),
        value: ref_value,
        datum: InlineDatum(datum_data),
        reference_script: None,
      },
      Output {
        address: address.from_verification_key(test_owner_pkh),
        value: user_value,
        datum: NoDatum,
        reference_script: None,
      },
    ],
    mint: minted,
    extra_signatories: [test_owner_pkh],
  }
}

test mint_valid_profile_nft() {
  profile_policy.mint(
    seed_ref(0),
    test_profile_id,
    test_owner_pkh,
    test_validator_hash,
    MintProfile,
    test_policy,
    valid_mint_tx(),
  )
}

test mint_rejects_missing_seed_utxo() {
  let tx =
    Transaction {
      ..valid_mint_tx(),
      inputs: [
        Input {
          output_reference: seed_ref(9),
          output: Output {
            address: address.from_verification_key(test_owner_pkh),
            value: assets.from_lovelace(10_000_000),
            datum: NoDatum,
            reference_script: None,
          },
        },
      ],
    }
  !profile_policy.mint(
    seed_ref(0),
    test_profile_id,
    test_owner_pkh,
    test_validator_hash,
    MintProfile,
    test_policy,
    tx,
  )
}

test mint_rejects_missing_owner_signature() {
  let tx = Transaction { ..valid_mint_tx(), extra_signatories: [] }
  !profile_policy.mint(
    seed_ref(0),
    test_profile_id,
    test_owner_pkh,
    test_validator_hash,
    MintProfile,
    test_policy,
    tx,
  )
}

test mint_rejects_incorrect_token_quantities() {
  let ref_name = cip68.reference_asset_name(test_profile_id)
  let user_name = cip68.user_asset_name(test_profile_id)
  let minted =
    assets.from_asset(test_policy, ref_name, 1)
      |> assets.add(test_policy, user_name, 2)
  let tx = Transaction { ..valid_mint_tx(), mint: minted }
  !profile_policy.mint(
    seed_ref(0),
    test_profile_id,
    test_owner_pkh,
    test_validator_hash,
    MintProfile,
    test_policy,
    tx,
  )
}

test mint_rejects_incorrect_labels() {
  let suffix = cip68.profile_asset_suffix(test_profile_id)
  let bad_ref = bytearray.concat(#"000643b1", suffix)
  let user_name = cip68.user_asset_name(test_profile_id)
  let minted =
    assets.from_asset(test_policy, bad_ref, 1)
      |> assets.add(test_policy, user_name, 1)
  let tx = Transaction { ..valid_mint_tx(), mint: minted }
  !profile_policy.mint(
    seed_ref(0),
    test_profile_id,
    test_owner_pkh,
    test_validator_hash,
    MintProfile,
    test_policy,
    tx,
  )
}

test mint_rejects_mismatched_nft_names() {
  let ref_name = cip68.reference_asset_name(test_profile_id)
  let other_user = cip68.user_asset_name("660e8400-e29b-41d4-a716-446655440000")
  let minted =
    assets.from_asset(test_policy, ref_name, 1)
      |> assets.add(test_policy, other_user, 1)
  let tx = Transaction { ..valid_mint_tx(), mint: minted }
  !profile_policy.mint(
    seed_ref(0),
    test_profile_id,
    test_owner_pkh,
    test_validator_hash,
    MintProfile,
    test_policy,
    tx,
  )
}

test mint_rejects_wrong_reference_destination() {
  let base = valid_mint_tx()
  expect [ref_out, user_out] = base.outputs
  let bad_ref_out =
    Output { ..ref_out, address: address.from_script(test_wrong_validator_hash) }
  let tx = Transaction { ..base, outputs: [bad_ref_out, user_out] }
  !profile_policy.mint(
    seed_ref(0),
    test_profile_id,
    test_owner_pkh,
    test_validator_hash,
    MintProfile,
    test_policy,
    tx,
  )
}

test mint_rejects_wrong_user_destination() {
  let base = valid_mint_tx()
  expect [ref_out, user_out] = base.outputs
  let bad_user_out =
    Output { ..user_out, address: address.from_verification_key(test_other_pkh) }
  let tx = Transaction { ..base, outputs: [ref_out, bad_user_out] }
  !profile_policy.mint(
    seed_ref(0),
    test_profile_id,
    test_owner_pkh,
    test_validator_hash,
    MintProfile,
    test_policy,
    tx,
  )
}

test mint_rejects_invalid_initial_datum() {
  let base = valid_mint_tx()
  expect [ref_out, user_out] = base.outputs
  let bad_datum: Data =
    Cip68ProfileDatum {
      ..valid_initial_datum(),
      version: 2,
    }
  let bad_ref_out = Output { ..ref_out, datum: InlineDatum(bad_datum) }
  let tx = Transaction { ..base, outputs: [bad_ref_out, user_out] }
  !profile_policy.mint(
    seed_ref(0),
    test_profile_id,
    test_owner_pkh,
    test_validator_hash,
    MintProfile,
    test_policy,
    tx,
  )
}

test mint_rejects_private_metadata_key() {
  let base = valid_mint_tx()
  expect [ref_out, user_out] = base.outputs
  let email_d: Data = "alice@example.com"
  let bad_datum: Data =
    Cip68ProfileDatum {
      ..valid_initial_datum(),
      metadata: [
        Pair("email", email_d),
        ..valid_metadata_pairs(test_profile_id, 1)
      ],
    }
  let bad_ref_out = Output { ..ref_out, datum: InlineDatum(bad_datum) }
  let tx = Transaction { ..base, outputs: [bad_ref_out, user_out] }
  !profile_policy.mint(
    seed_ref(0),
    test_profile_id,
    test_owner_pkh,
    test_validator_hash,
    MintProfile,
    test_policy,
    tx,
  )
}

test mint_rejects_burning() {
  let ref_name = cip68.reference_asset_name(test_profile_id)
  let user_name = cip68.user_asset_name(test_profile_id)
  let burned =
    assets.from_asset(test_policy, ref_name, -1)
      |> assets.add(test_policy, user_name, -1)
  let tx = Transaction { ..valid_mint_tx(), mint: burned }
  !profile_policy.mint(
    seed_ref(0),
    test_profile_id,
    test_owner_pkh,
    test_validator_hash,
    MintProfile,
    test_policy,
    tx,
  )
}
