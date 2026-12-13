use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/primitive/bytearray
use cardano/address.{VerificationKey}
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder}
use cip68.{Cip68ProfileDatum, ProfileExtra}

/// Redeemer for the CIP-68 profile reference metadata spending validator.
/// Reference NFT withdrawal, burning, and ownership transfer are unsupported in MVP.
pub type ProfileMetadataAction {
  UpdateMetadata
}

/// Unparameterized spending validator guarding CIP-68 profile reference NFTs.
///
/// Immutable identity (`policy_id`, `profile_id`, `owner_pkh`) is locked inside
/// the CIP-68 inline datum `extra` at mint time by `profile_policy` and must be
/// preserved identically across every metadata update while incrementing
/// `metadata_version` by 1.
validator profile_metadata {
  spend(
    datum_opt: Option<Cip68ProfileDatum>,
    redeemer: ProfileMetadataAction,
    own_out_ref: OutputReference,
    tx: Transaction,
  ) {
    let UpdateMetadata = redeemer
    expect Some(old_datum) = datum_opt
    let Transaction { inputs, outputs, mint, extra_signatories, .. } = tx

    expect Some(own_input) =
      list.find(inputs, fn(input) { input.output_reference == own_out_ref })
    let own_address = own_input.output.address
    let ProfileExtra { policy_id, profile_id, owner_pkh, metadata_version } =
      old_datum.extra

    // Prevent double-satisfaction: only one input from this validator credential may be spent.
    let script_inputs =
      list.filter(
        inputs,
        fn(input) {
          input.output.address.payment_credential == own_address.payment_credential
        },
      )
    let single_script_input = list.length(script_inputs) == 1

    let ref_name = cip68.reference_asset_name(profile_id)
    let user_name = cip68.user_asset_name(profile_id)

    let valid_old_state = and {
        bytearray.length(policy_id) == 28,
        bytearray.length(owner_pkh) == 28,
        cip68.valid_profile_datum(
          old_datum,
          policy_id,
          profile_id,
          owner_pkh,
          metadata_version,
        ),
        assets.has_nft_strict(own_input.output.value, policy_id, ref_name),
      }

    // Require original owner payment key authorization.
    let owner_signed = list.has(extra_signatories, owner_pkh)

    // Forbid minting or burning under this policy during metadata updates.
    let no_policy_mint = dict.is_empty(assets.tokens(mint, policy_id))

    // Require current ownership evidence of matching label-222 user NFT via
    // a consumed owner-controlled input.
    let user_nft_consumed_from_owner =
      list.any(
        inputs,
        fn(input) {
          and {
            input.output_reference != own_out_ref,
            input.output.address.payment_credential == VerificationKey(owner_pkh),
            assets.quantity_of(input.output.value, policy_id, user_name) == 1,
          }
        },
      )

    // Require returning the matching label-222 user NFT to the authorized owner.
    let user_nft_returned_to_owner =
      list.any(
        outputs,
        fn(out) {
          and {
            out.address.payment_credential == VerificationKey(owner_pkh),
            assets.quantity_of(out.value, policy_id, user_name) == 1,
          }
        },
      )

    // Exactly one continuing output at the exact validator address, and no
    // other output carrying the reference NFT (prevents withdrawal & ambiguity).
    let script_outputs =
      list.filter(outputs, fn(out) { out.address == own_address })
    let ref_nft_outputs =
      list.filter(
        outputs,
        fn(out) { assets.quantity_of(out.value, policy_id, ref_name) > 0 },
      )
    let valid_continuing =
      when (script_outputs, ref_nft_outputs) is {
        ([cont], [ref_out]) ->
          when cont.datum is {
            InlineDatum(raw_new_datum) -> {
              expect new_datum: Cip68ProfileDatum = raw_new_datum
              and {
                cont == ref_out,
                cont.reference_script == None,
                assets.has_nft_strict(cont.value, policy_id, ref_name),
                assets.lovelace_of(cont.value) >= assets.lovelace_of(
                  own_input.output.value,
                ),
                cip68.valid_profile_datum(
                  new_datum,
                  policy_id,
                  profile_id,
                  owner_pkh,
                  metadata_version + 1,
                ),
              }
            }
            _ -> False
          }
        _ -> False
      }

    and {
      single_script_input,
      valid_old_state,
      owner_signed,
      no_policy_mint,
      user_nft_consumed_from_owner,
      user_nft_returned_to_owner,
      valid_continuing,
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------

const test_profile_id: ByteArray = "550e8400-e29b-41d4-a716-446655440000"

const test_other_profile_id: ByteArray = "660e8400-e29b-41d4-a716-446655440000"

const test_policy: PolicyId =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const test_owner_pkh: VerificationKeyHash =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const test_other_pkh: VerificationKeyHash =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const test_validator_hash: ScriptHash =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

fn mock_ref(idx: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"2222222222222222222222222222222222222222222222222222222222222222",
    output_index: idx,
  }
}

fn make_datum(
  name: ByteArray,
  profile_id: ByteArray,
  owner_pkh: VerificationKeyHash,
  meta_ver: Int,
) -> Cip68ProfileDatum {
  let name_d: Data = name
  let id_d: Data = profile_id
  let user_d: Data = "alice"
  let url_d: Data = "https://kalki.example/u/alice"
  let ver_d: Data = meta_ver
  let desc_d: Data = "Updated bio"
  Cip68ProfileDatum {
    metadata: [
      Pair("description", desc_d),
      Pair("metadata_version", ver_d),
      Pair("name", name_d),
      Pair("profile_id", id_d),
      Pair("url", url_d),
      Pair("username", user_d),
    ],
    version: 1,
    extra: ProfileExtra {
      policy_id: test_policy,
      profile_id,
      owner_pkh,
      metadata_version: meta_ver,
    },
  }
}

fn valid_update_fixture() -> (Cip68ProfileDatum, OutputReference, Transaction) {
  let ref_name = cip68.reference_asset_name(test_profile_id)
  let user_name = cip68.user_asset_name(test_profile_id)
  let script_addr = address.from_script(test_validator_hash)
  let owner_addr = address.from_verification_key(test_owner_pkh)
  let old_datum = make_datum("Alice", test_profile_id, test_owner_pkh, 1)
  let new_datum = make_datum("Alice v2", test_profile_id, test_owner_pkh, 2)
  let old_datum_data: Data = old_datum
  let new_datum_data: Data = new_datum
  let ref_in_ref = mock_ref(0)
  let user_in_ref = mock_ref(1)
  let ref_value =
    assets.from_lovelace(2_500_000) |> assets.add(test_policy, ref_name, 1)
  let user_value =
    assets.from_lovelace(2_000_000) |> assets.add(test_policy, user_name, 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: ref_in_ref,
          output: Output {
            address: script_addr,
            value: ref_value,
            datum: InlineDatum(old_datum_data),
            reference_script: None,
          },
        },
        Input {
          output_reference: user_in_ref,
          output: Output {
            address: owner_addr,
            value: user_value,
            datum: NoDatum,
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: script_addr,
          value: ref_value,
          datum: InlineDatum(new_datum_data),
          reference_script: None,
        },
        Output {
          address: owner_addr,
          value: user_value,
          datum: NoDatum,
          reference_script: None,
        },
      ],
      extra_signatories: [test_owner_pkh],
    }
  (old_datum, ref_in_ref, tx)
}

test metadata_valid_update() {
  let (old_datum, own_ref, tx) = valid_update_fixture()
  profile_metadata.spend(Some(old_datum), UpdateMetadata, own_ref, tx)
}

test metadata_rejects_unauthorized_update() {
  let (old_datum, own_ref, tx) = valid_update_fixture()
  let bad_tx = Transaction { ..tx, extra_signatories: [test_other_pkh] }
  !profile_metadata.spend(Some(old_datum), UpdateMetadata, own_ref, bad_tx)
}

test metadata_rejects_missing_user_nft_evidence() {
  let (old_datum, own_ref, tx) = valid_update_fixture()
  expect [ref_in, _user_in] = tx.inputs
  let bad_tx = Transaction { ..tx, inputs: [ref_in] }
  !profile_metadata.spend(Some(old_datum), UpdateMetadata, own_ref, bad_tx)
}

test metadata_rejects_user_nft_not_returned_to_owner() {
  let (old_datum, own_ref, tx) = valid_update_fixture()
  expect [cont_out, user_out] = tx.outputs
  let stolen_user =
    Output { ..user_out, address: address.from_verification_key(test_other_pkh) }
  let bad_tx = Transaction { ..tx, outputs: [cont_out, stolen_user] }
  !profile_metadata.spend(Some(old_datum), UpdateMetadata, own_ref, bad_tx)
}

test metadata_rejects_modified_immutable_identity() {
  let (old_datum, own_ref, tx) = valid_update_fixture()
  expect [cont_out, user_out] = tx.outputs
  let tampered_datum: Data =
    make_datum("Alice v2", test_other_profile_id, test_owner_pkh, 2)
  let bad_cont = Output { ..cont_out, datum: InlineDatum(tampered_datum) }
  let bad_tx = Transaction { ..tx, outputs: [bad_cont, user_out] }
  !profile_metadata.spend(Some(old_datum), UpdateMetadata, own_ref, bad_tx)
}

test metadata_rejects_modified_owner_pkh() {
  let (old_datum, own_ref, tx) = valid_update_fixture()
  expect [cont_out, user_out] = tx.outputs
  let tampered_datum: Data =
    make_datum("Alice v2", test_profile_id, test_other_pkh, 2)
  let bad_cont = Output { ..cont_out, datum: InlineDatum(tampered_datum) }
  let bad_tx = Transaction { ..tx, outputs: [bad_cont, user_out] }
  !profile_metadata.spend(Some(old_datum), UpdateMetadata, own_ref, bad_tx)
}

test metadata_rejects_missing_continuing_output() {
  let (old_datum, own_ref, tx) = valid_update_fixture()
  expect [_cont_out, user_out] = tx.outputs
  let bad_tx = Transaction { ..tx, outputs: [user_out] }
  !profile_metadata.spend(Some(old_datum), UpdateMetadata, own_ref, bad_tx)
}

test metadata_rejects_duplicate_continuing_outputs() {
  let (old_datum, own_ref, tx) = valid_update_fixture()
  expect [cont_out, user_out] = tx.outputs
  let extra_script_out =
    Output {
      address: address.from_script(test_validator_hash),
      value: assets.from_lovelace(2_000_000),
      datum: NoDatum,
      reference_script: None,
    }
  let bad_tx =
    Transaction { ..tx, outputs: [cont_out, extra_script_out, user_out] }
  !profile_metadata.spend(Some(old_datum), UpdateMetadata, own_ref, bad_tx)
}

test metadata_rejects_unauthorized_reference_withdrawal() {
  let (old_datum, own_ref, tx) = valid_update_fixture()
  expect [cont_out, user_out] = tx.outputs
  let withdrawn =
    Output { ..cont_out, address: address.from_verification_key(test_owner_pkh) }
  let bad_tx = Transaction { ..tx, outputs: [withdrawn, user_out] }
  !profile_metadata.spend(Some(old_datum), UpdateMetadata, own_ref, bad_tx)
}

test metadata_rejects_reduced_locked_ada() {
  let (old_datum, own_ref, tx) = valid_update_fixture()
  expect [cont_out, user_out] = tx.outputs
  let ref_name = cip68.reference_asset_name(test_profile_id)
  let drained_value =
    assets.from_lovelace(2_000_000) |> assets.add(test_policy, ref_name, 1)
  let bad_cont = Output { ..cont_out, value: drained_value }
  let bad_tx = Transaction { ..tx, outputs: [bad_cont, user_out] }
  !profile_metadata.spend(Some(old_datum), UpdateMetadata, own_ref, bad_tx)
}

test metadata_rejects_double_satisfaction_multiple_script_inputs() {
  let (old_datum, own_ref, tx) = valid_update_fixture()
  expect [ref_in, user_in] = tx.inputs
  let second_script_in =
    Input { ..ref_in, output_reference: mock_ref(9) }
  let bad_tx = Transaction { ..tx, inputs: [ref_in, second_script_in, user_in] }
  !profile_metadata.spend(Some(old_datum), UpdateMetadata, own_ref, bad_tx)
}
