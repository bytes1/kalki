import "server-only";
import { ed25519 } from "@noble/curves/ed25519.js";
import { blake2b } from "@noble/hashes/blake2.js";
import { hex } from "@scure/base";
import { decode, decodeFirst, type DecodeOptions } from "cborg";
import { mConStr0 } from "@meshsdk/common";
import { addVKeyWitnessSetToTransaction, OfflineEvaluator } from "@meshsdk/core-cst";
import {
  collateral,
  collateralReturn,
  guard,
  minCoin,
  mint,
  networkId,
  output,
  spend,
  TxBuilder,
  validity,
} from "@meshsdk/transaction";
import { paymentAddress, refKey } from "@/lib/payments/contracts";
import { SocialFailure } from "@/lib/social-signing/errors";
import { deriveProfileScripts, type LoadedProfileBlueprint } from "./blueprint";
import {
  MIN_COLLATERAL_LOVELACE,
  profileAssetUnits,
  type OwnershipState,
  type PublicOnchainMetadata,
} from "./contracts";
import { buildCip68ProfileDatum, parseCip68ProfileDatumCbor } from "./datum";
import type { AssetHolder, ScriptChainTx, ScriptProtocolBundle, ScriptUtxo } from "./provider";

const MAX_SCRIPT_TX_FEE = 3_000_000n;

const cborOptions = {
  useMaps: true, strict: true, rejectDuplicateMapKeys: true, allowIndefinite: true,
  allowUndefined: false, allowNaN: false, allowInfinity: false,
  tags: { 24: (decodeEmbedded) => decodeEmbedded(), 258: (decodeSet) => decodeSet() },
} satisfies DecodeOptions;

function isPlainFundingUtxo(utxo: ScriptUtxo) {
  return !utxo.inlineDatum && !utxo.dataHash && !utxo.referenceScriptHash && !utxo.collateral && !utxo.reference;
}

export function isEligibleCollateral(utxo: ScriptUtxo, ownerAddress: string) {
  const units = Object.keys(utxo.value);
  return (
    utxo.address === ownerAddress &&
    isPlainFundingUtxo(utxo) &&
    units.length === 1 &&
    units[0] === "lovelace" &&
    (utxo.value.lovelace ?? 0n) >= MIN_COLLATERAL_LOVELACE
  );
}

function toMeshUtxo(utxo: ScriptUtxo) {
  return {
    txHash: utxo.txHash,
    outputIndex: utxo.index,
    address: utxo.address,
    value: { ...utxo.value, lovelace: utxo.value.lovelace ?? 0n },
    ...(utxo.inlineDatum ? { datum: { type: "inline" as const, data: { type: "CBOR" as const, content: utxo.inlineDatum } } } : {}),
  };
}

function makeEvaluator(utxos: ScriptUtxo[]) {
  const fetcher = {
    fetchUTxOs: async (txHash: string, idx?: number) =>
      utxos
        .filter((u) => u.txHash === txHash && (idx === undefined || u.index === idx))
        .map((u) => ({
          input: { txHash: u.txHash, outputIndex: u.index },
          output: {
            address: u.address,
            amount: Object.entries(u.value).map(([unit, qty]) => ({ unit, quantity: String(qty) })),
            ...(u.inlineDatum ? { plutusData: u.inlineDatum } : {}),
            ...(u.dataHash ? { dataHash: u.dataHash } : {}),
          },
        })),
  };
  return new OfflineEvaluator(fetcher as never, "preprod");
}

export function readUnsignedTxHash(unsignedHex: string): string {
  if (unsignedHex.length > 131_072 || !/^(?:[a-f0-9]{2})+$/i.test(unsignedHex)) {
    throw new Error("Invalid unsigned transaction encoding.");
  }
  const bytes = hex.decode(unsignedHex.toLowerCase());
  if (bytes[0] !== 0x84) throw new Error("Unsupported transaction envelope.");
  const [body, rest] = decodeFirst(bytes.subarray(1), cborOptions);
  if (!(body instanceof Map)) throw new Error("Invalid transaction body.");
  const bodyBytes = bytes.subarray(1, bytes.length - rest.length);
  return hex.encode(blake2b(bodyBytes, { dkLen: 32 }));
}

/**
 * Verifies a CIP-30 partial vkey witness against `expectedTxHash` and
 * `expectedSignerPkh`, then merges it into the Plutus V3 unsigned transaction
 * without modifying body bytes, scripts, or redeemers.
 */
export function verifyAndAttachPlutusWitness(
  unsignedHex: string,
  witnessHex: string,
  expectedTxHash: string,
  expectedSignerPkh: string,
): string {
  const actualHash = readUnsignedTxHash(unsignedHex);
  if (actualHash !== expectedTxHash) {
    throw new Error("Transaction body hash mismatch.");
  }
  if (witnessHex.length > 8192 || !/^(?:[a-f0-9]{2})+$/i.test(witnessHex)) {
    throw new Error("Invalid wallet witness encoding.");
  }
  const decoded: unknown = decode(hex.decode(witnessHex.toLowerCase()), cborOptions);
  if (!(decoded instanceof Map) || decoded.size !== 1 || !decoded.has(0)) {
    throw new Error("Unexpected witness set structure.");
  }
  const signatures = decoded.get(0);
  if (!Array.isArray(signatures) || signatures.length < 1 || signatures.length > 4) {
    throw new Error("Expected at least one verification-key signature.");
  }
  const hashBytes = hex.decode(expectedTxHash);
  let matchedOwner = false;
  for (const entry of signatures) {
    if (!Array.isArray(entry) || entry.length !== 2) throw new Error("Malformed vkey witness entry.");
    const [pub, sig] = entry;
    if (!(pub instanceof Uint8Array) || pub.length !== 32 || !(sig instanceof Uint8Array) || sig.length !== 64) {
      throw new Error("Malformed Ed25519 witness bytes.");
    }
    if (!ed25519.verify(sig, hashBytes, pub, { zip215: false })) {
      throw new Error("Invalid Ed25519 signature on transaction hash.");
    }
    if (hex.encode(blake2b(pub, { dkLen: 28 })) === expectedSignerPkh) {
      matchedOwner = true;
    }
  }
  if (!matchedOwner) {
    throw new Error("Witness does not include the verified owner payment key.");
  }
  const signedHex = addVKeyWitnessSetToTransaction(unsignedHex, witnessHex);
  if (readUnsignedTxHash(signedHex) !== expectedTxHash) {
    throw new Error("Signed transaction altered the bound transaction body.");
  }
  return signedHex;
}

export async function buildProfileMintTx(input: {
  blueprint: LoadedProfileBlueprint;
  profileId: string;
  ownerAddress: string;
  seed: ScriptUtxo;
  fundingUtxos: ScriptUtxo[];
  collateralUtxo: ScriptUtxo;
  metadata: PublicOnchainMetadata;
  protocol: ScriptProtocolBundle;
  expiresSlot: number;
}) {
  const owner = paymentAddress(input.ownerAddress);
  if (!owner?.credentialHash) {
    throw new SocialFailure(400, "INVALID_OWNER_ADDRESS", "Choose a supported key-controlled Cardano Preprod payment address.");
  }
  if (input.seed.address !== owner.address || !isPlainFundingUtxo(input.seed)) {
    throw new SocialFailure(409, "INVALID_SEED_UTXO", "Select an unspent key-controlled Preprod UTxO as the one-shot seed.");
  }
  if (!isEligibleCollateral(input.collateralUtxo, owner.address)) {
    throw new SocialFailure(
      409,
      "COLLATERAL_REQUIRED",
      "A pure-ADA collateral UTxO of at least 2 ADA (5 ADA recommended) is required. Set collateral in your Cardano wallet settings; Kalki will not create a collateral transaction automatically.",
    );
  }
  if (input.metadata.profileId !== input.profileId || input.metadata.metadataVersion !== 1) {
    throw new SocialFailure(400, "INVALID_METADATA", "Initial on-chain profile metadata must start at version 1.");
  }

  const scripts = deriveProfileScripts(input.blueprint, {
    seedTxHash: input.seed.txHash,
    seedOutputIndex: input.seed.index,
    profileId: input.profileId,
    ownerPaymentCredential: owner.credentialHash,
  });

  const datumData = buildCip68ProfileDatum({
    policyId: scripts.policyId,
    ownerPaymentCredential: owner.credentialHash,
    metadata: input.metadata,
  });

  const refMin = minCoin(
    output({
      address: scripts.metadataScriptAddress,
      value: { [scripts.referenceAssetUnit]: 1n },
      datum: { type: "inline", data: datumData },
    }),
    input.protocol.params,
  );
  const userMin = minCoin(
    output({ address: owner.address, value: { [scripts.userAssetUnit]: 1n } }),
    input.protocol.params,
  );

  const uniqueUtxos = new Map<string, ScriptUtxo>();
  for (const u of [input.seed, input.collateralUtxo, ...input.fundingUtxos]) {
    if (u.address === owner.address && isPlainFundingUtxo(u)) uniqueUtxos.set(refKey(u), u);
  }
  const allUtxos = [...uniqueUtxos.values()];
  const payerUtxos = allUtxos.filter((u) => refKey(u) !== refKey(input.collateralUtxo));
  if (!payerUtxos.length) payerUtxos.push(input.seed);

  try {
    const builder = new TxBuilder({
      network: "preprod",
      params: input.protocol.params,
      costModels: input.protocol.costModels,
      evaluator: makeEvaluator(allUtxos),
    });
    const built = await builder.build(
      [
        spend.pubKey({ utxo: toMeshUtxo(input.seed) }),
        mint.plutus({
          script: { code: scripts.policyScriptDoubleCbor, version: "V3" },
          redeemer: { data: mConStr0([]) },
          assets: { [scripts.referenceAssetName]: 1n, [scripts.userAssetName]: 1n },
        }),
        output({
          address: scripts.metadataScriptAddress,
          value: { lovelace: refMin, [scripts.referenceAssetUnit]: 1n },
          datum: { type: "inline", data: datumData },
        }),
        output({
          address: owner.address,
          value: { lovelace: userMin, [scripts.userAssetUnit]: 1n },
        }),
        collateral({ utxo: toMeshUtxo(input.collateralUtxo) }),
        collateralReturn({ address: owner.address }),
        guard.pubKey({ keyHash: owner.credentialHash }),
        validity({ invalidHereafter: input.expiresSlot }),
        networkId({ network: "testnet" }),
      ],
      { payer: { changeAddress: owner.address, utxos: payerUtxos.map(toMeshUtxo) } },
    );

    if (built.fee > MAX_SCRIPT_TX_FEE) {
      throw new Error("Mint transaction fee exceeded safety bound.");
    }
    const txHash = readUnsignedTxHash(built.tx);
    if (txHash !== built.txHash) throw new Error("Built transaction hash mismatch.");
    return {
      unsigned: built.tx,
      txHash,
      fee: String(built.fee),
      lockedLovelace: String(refMin),
      userOutputLovelace: String(userMin),
      expiresSlot: input.expiresSlot,
      scripts,
    };
  } catch (cause) {
    if (cause instanceof SocialFailure) throw cause;
    throw Object.assign(
      new SocialFailure(409, "MINT_BUILD_FAILED", "Could not build and evaluate the CIP-68 profile mint transaction. Check Preprod ADA balance, UTxOs, and collateral."),
      { cause },
    );
  }
}

export async function buildProfileUpdateTx(input: {
  blueprint: LoadedProfileBlueprint;
  policyId: string;
  profileId: string;
  ownerAddress: string;
  referenceUtxo: ScriptUtxo;
  userNftUtxo: ScriptUtxo;
  fundingUtxos: ScriptUtxo[];
  collateralUtxo: ScriptUtxo;
  nextMetadata: PublicOnchainMetadata;
  protocol: ScriptProtocolBundle;
  expiresSlot: number;
}) {
  const owner = paymentAddress(input.ownerAddress);
  if (!owner?.credentialHash) {
    throw new SocialFailure(400, "INVALID_OWNER_ADDRESS", "Choose a supported key-controlled Cardano Preprod payment address.");
  }
  if (!isEligibleCollateral(input.collateralUtxo, owner.address)) {
    throw new SocialFailure(
      409,
      "COLLATERAL_REQUIRED",
      "A pure-ADA collateral UTxO of at least 2 ADA (5 ADA recommended) is required. Set collateral in your Cardano wallet settings.",
    );
  }
  if (!input.referenceUtxo.inlineDatum || input.referenceUtxo.address !== input.blueprint.metadataScriptAddress) {
    throw new SocialFailure(409, "REFERENCE_UTXO_INVALID", "The on-chain reference NFT UTxO could not be validated.");
  }
  const currentDatum = parseCip68ProfileDatumCbor(input.referenceUtxo.inlineDatum);
  if (
    !currentDatum ||
    currentDatum.extra.policyId !== input.policyId ||
    currentDatum.extra.profileId !== input.profileId ||
    currentDatum.extra.ownerPaymentCredential !== owner.credentialHash
  ) {
    throw new SocialFailure(409, "REFERENCE_DATUM_INVALID", "On-chain reference datum does not match the immutable profile identity.");
  }
  if (input.nextMetadata.metadataVersion !== currentDatum.extra.metadataVersion + 1) {
    throw new SocialFailure(409, "VERSION_MISMATCH", "Metadata version must increment sequentially.");
  }

  const { referenceAssetUnit: refUnit, userAssetUnit: userUnit } = profileAssetUnits(input.policyId, input.profileId);
  if (input.referenceUtxo.value[refUnit] !== 1n) {
    throw new SocialFailure(409, "REFERENCE_UTXO_INVALID", "Reference NFT is missing from the script UTxO.");
  }
  if (input.userNftUtxo.value[userUnit] !== 1n || paymentAddress(input.userNftUtxo.address)?.credentialHash !== owner.credentialHash) {
    throw new SocialFailure(403, "USER_NFT_REQUIRED", "Your connected wallet must currently hold the label-222 user NFT to update on-chain metadata.");
  }

  const nextDatumData = buildCip68ProfileDatum({
    policyId: input.policyId,
    ownerPaymentCredential: owner.credentialHash,
    metadata: input.nextMetadata,
  });

  const contMin = minCoin(
    output({
      address: input.blueprint.metadataScriptAddress,
      value: { [refUnit]: 1n },
      datum: { type: "inline", data: nextDatumData },
    }),
    input.protocol.params,
  );
  const oldLocked = input.referenceUtxo.value.lovelace ?? 0n;
  const contLovelace = contMin > oldLocked ? contMin : oldLocked;

  const userReturnValue: Record<string, bigint> = { ...input.userNftUtxo.value };
  const userMin = minCoin(
    output({ address: owner.address, value: userReturnValue }),
    input.protocol.params,
  );
  const userReturnLovelace = (userReturnValue.lovelace ?? 0n) > userMin ? userReturnValue.lovelace : userMin;

  const uniqueUtxos = new Map<string, ScriptUtxo>([
    [refKey(input.referenceUtxo), input.referenceUtxo],
    [refKey(input.userNftUtxo), input.userNftUtxo],
    [refKey(input.collateralUtxo), input.collateralUtxo],
  ]);
  for (const u of input.fundingUtxos) {
    if (u.address === owner.address && isPlainFundingUtxo(u)) uniqueUtxos.set(refKey(u), u);
  }
  const payerUtxos = [...uniqueUtxos.values()].filter(
    (u) => u.address === owner.address && refKey(u) !== refKey(input.collateralUtxo) && refKey(u) !== refKey(input.userNftUtxo),
  );

  try {
    const builder = new TxBuilder({
      network: "preprod",
      params: input.protocol.params,
      costModels: input.protocol.costModels,
      evaluator: makeEvaluator([...uniqueUtxos.values()]),
    });
    const built = await builder.build(
      [
        spend.plutus({
          utxo: toMeshUtxo(input.referenceUtxo),
          script: { code: input.blueprint.metadataScriptDoubleCbor, version: "V3" },
          redeemer: { data: mConStr0([]) },
        }),
        spend.pubKey({ utxo: toMeshUtxo(input.userNftUtxo) }),
        output({
          address: input.blueprint.metadataScriptAddress,
          value: { lovelace: contLovelace, [refUnit]: 1n },
          datum: { type: "inline", data: nextDatumData },
        }),
        output({
          address: owner.address,
          value: { ...userReturnValue, lovelace: userReturnLovelace },
        }),
        collateral({ utxo: toMeshUtxo(input.collateralUtxo) }),
        collateralReturn({ address: owner.address }),
        guard.pubKey({ keyHash: owner.credentialHash }),
        validity({ invalidHereafter: input.expiresSlot }),
        networkId({ network: "testnet" }),
      ],
      { payer: { changeAddress: owner.address, utxos: payerUtxos.map(toMeshUtxo) } },
    );

    if (built.fee > MAX_SCRIPT_TX_FEE) {
      throw new Error("Update transaction fee exceeded safety bound.");
    }
    const txHash = readUnsignedTxHash(built.tx);
    if (txHash !== built.txHash) throw new Error("Built transaction hash mismatch.");
    return {
      unsigned: built.tx,
      txHash,
      fee: String(built.fee),
      lockedLovelace: String(contLovelace),
      expiresSlot: input.expiresSlot,
      targetVersion: input.nextMetadata.metadataVersion,
    };
  } catch (cause) {
    if (cause instanceof SocialFailure) throw cause;
    throw Object.assign(
      new SocialFailure(409, "UPDATE_BUILD_FAILED", "Could not build and evaluate the metadata update transaction. Check Preprod ADA, user NFT ownership, and collateral."),
      { cause },
    );
  }
}

export type OnchainVerificationRecord = {
  profileId: string;
  policyId: string;
  referenceAssetUnit: string;
  userAssetUnit: string;
  metadataScriptHash: string;
  metadataScriptAddress: string;
  seedTransactionHash: string;
  seedOutputIndex: number;
  ownerPaymentCredential: string;
  mintTransactionHash: string;
};

export type VerificationOutcome = {
  mintVerified: boolean;
  canonicalConfirmed: boolean;
  confirmations: number;
  ownershipState: OwnershipState;
  badgeVerified: boolean;
  reason: string | null;
  liveMetadataVersion: number | null;
  liveMetadata: PublicOnchainMetadata | null;
  liveRefTxHash: string | null;
  liveRefOutputIndex: number | null;
  blockHash: string | null;
  blockHeight: number | null;
};

function netPolicyDelta(tx: ScriptChainTx, policyId: string): Map<string, bigint> {
  const delta = new Map<string, bigint>();
  for (const input of tx.inputs) {
    if (input.collateral || input.reference) continue;
    for (const [unit, qty] of Object.entries(input.value)) {
      if (unit.startsWith(policyId)) delta.set(unit, (delta.get(unit) ?? 0n) - qty);
    }
  }
  for (const out of tx.outputs) {
    for (const [unit, qty] of Object.entries(out.value)) {
      if (unit.startsWith(policyId)) delta.set(unit, (delta.get(unit) ?? 0n) + qty);
    }
  }
  for (const [unit, qty] of delta) {
    if (qty === 0n) delta.delete(unit);
  }
  return delta;
}

/**
 * Independently verifies a CIP-68 profile NFT pair from raw chain evidence:
 * 1. Re-derives the expected policy ID and asset units from the compiled blueprint + seed parameters.
 * 2. Checks the mint transaction's validity, canonical block, confirmations, seed input, exact minted pair,
 *    reference validator destination, user destination credential, and initial CIP-68 inline datum.
 * 3. Checks the live reference NFT UTxO at the validator address and its current CIP-68 inline datum.
 * 4. Checks current ownership of the matching label-222 user NFT against `ownerPaymentCredential`.
 */
export function verifyOnchainMintEvidence(input: {
  blueprint: LoadedProfileBlueprint;
  record: OnchainVerificationRecord;
  mintTx: ScriptChainTx | null;
  canonicalBlock: { hash: string; height: number; slot: number } | null;
  tip: { hash: string; height: number; slot: number };
  confirmationDepth: number;
  refHolders: AssetHolder[];
  refUtxos: ScriptUtxo[];
  userHolders: AssetHolder[];
}): VerificationOutcome {
  const { record } = input;
  const derived = deriveProfileScripts(input.blueprint, {
    seedTxHash: record.seedTransactionHash,
    seedOutputIndex: record.seedOutputIndex,
    profileId: record.profileId,
    ownerPaymentCredential: record.ownerPaymentCredential,
  });

  const reject = (reason: string): VerificationOutcome => ({
    mintVerified: false,
    canonicalConfirmed: false,
    confirmations: 0,
    ownershipState: "unverified",
    badgeVerified: false,
    reason,
    liveMetadataVersion: null,
    liveMetadata: null,
    liveRefTxHash: null,
    liveRefOutputIndex: null,
    blockHash: null,
    blockHeight: null,
  });

  if (
    record.policyId !== derived.policyId ||
    record.referenceAssetUnit !== derived.referenceAssetUnit ||
    record.userAssetUnit !== derived.userAssetUnit ||
    record.metadataScriptHash !== derived.metadataScriptHash ||
    record.metadataScriptAddress !== derived.metadataScriptAddress
  ) {
    return reject("POLICY_DERIVATION_MISMATCH");
  }

  const tx = input.mintTx;
  if (!tx) {
    return reject("MINT_TX_NOT_FOUND");
  }
  if (!tx.validContract || tx.hash !== record.mintTransactionHash) {
    return reject("MINT_TX_INVALID");
  }
  const canonical =
    input.canonicalBlock !== null &&
    input.canonicalBlock.hash === tx.blockHash &&
    input.canonicalBlock.height === tx.blockHeight &&
    input.canonicalBlock.slot === tx.slot &&
    input.tip.height >= tx.blockHeight &&
    input.tip.slot >= tx.slot;
  if (!canonical) {
    return reject("BLOCK_NOT_CANONICAL");
  }

  const consumedSeed = tx.inputs.some(
    (item) => !item.collateral && !item.reference && item.txHash === record.seedTransactionHash && item.index === record.seedOutputIndex,
  );
  if (!consumedSeed) {
    return reject("SEED_UTXO_NOT_CONSUMED");
  }

  const minted = netPolicyDelta(tx, derived.policyId);
  if (
    minted.size !== 2 ||
    minted.get(derived.referenceAssetUnit) !== 1n ||
    minted.get(derived.userAssetUnit) !== 1n
  ) {
    return reject("MINT_QUANTITIES_INVALID");
  }

  const refMintOutputs = tx.outputs.filter((o) => (o.value[derived.referenceAssetUnit] ?? 0n) > 0n);
  if (refMintOutputs.length !== 1) return reject("REFERENCE_MINT_OUTPUT_INVALID");
  const refMintOut = refMintOutputs[0];
  const refMintUnits = Object.keys(refMintOut.value);
  if (
    refMintOut.address !== derived.metadataScriptAddress ||
    refMintOut.referenceScriptHash !== null ||
    refMintUnits.length !== 2 ||
    refMintOut.value[derived.referenceAssetUnit] !== 1n ||
    !refMintOut.inlineDatum
  ) {
    return reject("REFERENCE_MINT_DESTINATION_INVALID");
  }
  const initialDatum = parseCip68ProfileDatumCbor(refMintOut.inlineDatum);
  if (
    !initialDatum ||
    initialDatum.extra.policyId !== derived.policyId ||
    initialDatum.extra.profileId !== record.profileId ||
    initialDatum.extra.ownerPaymentCredential !== record.ownerPaymentCredential ||
    initialDatum.extra.metadataVersion !== 1
  ) {
    return reject("INITIAL_DATUM_INVALID");
  }

  const userMintOutputs = tx.outputs.filter((o) => (o.value[derived.userAssetUnit] ?? 0n) > 0n);
  if (userMintOutputs.length !== 1) return reject("USER_MINT_OUTPUT_INVALID");
  const userMintOwner = paymentAddress(userMintOutputs[0].address);
  if (!userMintOwner || userMintOwner.credentialHash !== record.ownerPaymentCredential || userMintOutputs[0].value[derived.userAssetUnit] !== 1n) {
    return reject("USER_MINT_OWNER_MISMATCH");
  }

  const confirmations = input.tip.height - tx.blockHeight + 1;
  const canonicalConfirmed = confirmations >= input.confirmationDepth;

  // Verify live reference NFT UTxO at the validator address
  const liveRefHolderOk =
    input.refHolders.length === 1 &&
    input.refHolders[0].address === derived.metadataScriptAddress &&
    input.refHolders[0].quantity === 1n;
  const liveRefUtxo = input.refUtxos.length === 1 ? input.refUtxos[0] : null;
  const liveDatum = liveRefUtxo?.inlineDatum ? parseCip68ProfileDatumCbor(liveRefUtxo.inlineDatum) : null;
  const liveRefValid = Boolean(
    liveRefHolderOk &&
    liveRefUtxo &&
    liveRefUtxo.address === derived.metadataScriptAddress &&
    liveRefUtxo.referenceScriptHash === null &&
    Object.keys(liveRefUtxo.value).length === 2 &&
    liveRefUtxo.value[derived.referenceAssetUnit] === 1n &&
    liveDatum &&
    liveDatum.extra.policyId === derived.policyId &&
    liveDatum.extra.profileId === record.profileId &&
    liveDatum.extra.ownerPaymentCredential === record.ownerPaymentCredential &&
    liveDatum.extra.metadataVersion >= 1,
  );
  if (!liveRefValid || !liveDatum || !liveRefUtxo) {
    return {
      mintVerified: true,
      canonicalConfirmed,
      confirmations,
      ownershipState: "unverified",
      badgeVerified: false,
      reason: "LIVE_REFERENCE_UTXO_INVALID",
      liveMetadataVersion: null,
      liveMetadata: null,
      liveRefTxHash: null,
      liveRefOutputIndex: null,
      blockHash: tx.blockHash,
      blockHeight: tx.blockHeight,
    };
  }

  // Verify current label-222 user NFT ownership against the verified profile payment credential
  const totalUserQty = input.userHolders.reduce((sum, h) => sum + h.quantity, 0n);
  let ownershipState: OwnershipState = "unverified";
  let reason: string | null = null;
  if (input.userHolders.length === 1 && totalUserQty === 1n) {
    const holderAddr = paymentAddress(input.userHolders[0].address);
    if (holderAddr?.credentialHash === record.ownerPaymentCredential) {
      ownershipState = "verified";
    } else {
      ownershipState = "transferred";
      reason = "USER_NFT_TRANSFERRED";
    }
  } else if (totalUserQty > 0n) {
    ownershipState = "transferred";
    reason = "USER_NFT_TRANSFERRED";
  } else {
    ownershipState = "unverified";
    reason = "USER_NFT_NOT_FOUND";
  }

  return {
    mintVerified: true,
    canonicalConfirmed,
    confirmations,
    ownershipState,
    badgeVerified: canonicalConfirmed && ownershipState === "verified",
    reason,
    liveMetadataVersion: liveDatum.extra.metadataVersion,
    liveMetadata: liveDatum.metadata,
    liveRefTxHash: liveRefUtxo.txHash,
    liveRefOutputIndex: liveRefUtxo.index,
    blockHash: tx.blockHash,
    blockHeight: tx.blockHeight,
  };
}
