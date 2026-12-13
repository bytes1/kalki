import "server-only";
import { ed25519 } from "@noble/curves/ed25519.js";
import { blake2b } from "@noble/hashes/blake2.js";
import { hex } from "@scure/base";
import { decode, decodeFirst, type DecodeOptions } from "cborg";
import { addVKeyWitnessSetToTransaction } from "@meshsdk/core-cst";
import { metadata, minCoin, networkId, output, TxBuilder, validity } from "@meshsdk/transaction";
import { paymentAddress, refKey } from "@/lib/payments/contracts";
import type { Coin } from "@/lib/payments/ledger";
import type { ChainProvider } from "@/lib/payments/provider";
import { SocialFailure } from "@/lib/social-signing/errors";
import {
  ANCHOR_METADATA_LABEL,
  ANCHOR_NETWORK,
  ANCHOR_PROTOCOL,
  ANCHOR_PROTOCOL_VERSION,
  anchorChainMetadataSchema,
  buildAnchorChainMetadata,
} from "./contracts";
import type { AnchorChainTransaction } from "./provider";

const MAX_ANCHOR_TX_FEE = 2_000_000n;

const cborOptions = {
  useMaps: true, strict: true, rejectDuplicateMapKeys: true, allowIndefinite: true,
  allowUndefined: false, allowNaN: false, allowInfinity: false, tags: { 258: (decodeSet) => decodeSet() },
} satisfies DecodeOptions;

export function readAnchorTxBodyHash(unsignedHex: string): string {
  if (unsignedHex.length > 65_536 || !/^(?:[a-f0-9]{2})+$/i.test(unsignedHex)) {
    throw new Error("Invalid anchor transaction encoding.");
  }
  const bytes = hex.decode(unsignedHex.toLowerCase());
  if (bytes[0] !== 0x84) throw new Error("Unsupported transaction envelope.");
  const [body, rest] = decodeFirst(bytes.subarray(1), cborOptions);
  if (!(body instanceof Map)) throw new Error("Invalid transaction body.");
  const bodyBytes = bytes.subarray(1, bytes.length - rest.length);
  return hex.encode(blake2b(bodyBytes, { dkLen: 32 }));
}

export function attachAnchorWitness(
  unsignedHex: string,
  witnessHex: string,
  expectedTxHash: string,
  expectedSignerPkh: string,
): string {
  const actualHash = readAnchorTxBodyHash(unsignedHex);
  if (actualHash !== expectedTxHash) {
    throw new Error("Anchor transaction body hash mismatch.");
  }
  if (witnessHex.length > 4096 || !/^(?:[a-f0-9]{2})+$/i.test(witnessHex)) {
    throw new Error("Invalid anchor witness encoding.");
  }
  const decoded: unknown = decode(hex.decode(witnessHex.toLowerCase()), cborOptions);
  if (!(decoded instanceof Map) || decoded.size !== 1 || !decoded.has(0)) {
    throw new Error("Unexpected anchor witness set structure.");
  }
  const signatures = decoded.get(0);
  if (!Array.isArray(signatures) || signatures.length !== 1 || !Array.isArray(signatures[0]) || signatures[0].length !== 2) {
    throw new Error("Expected single Ed25519 witness entry.");
  }
  const [pub, sig] = signatures[0];
  if (!(pub instanceof Uint8Array) || pub.length !== 32 || !(sig instanceof Uint8Array) || sig.length !== 64) {
    throw new Error("Malformed Ed25519 witness bytes.");
  }
  if (
    hex.encode(blake2b(pub, { dkLen: 28 })) !== expectedSignerPkh ||
    !ed25519.verify(sig, hex.decode(expectedTxHash), pub, { zip215: false })
  ) {
    throw new Error("Anchor witness did not match the authorized operator key.");
  }
  // Preserves auxiliary metadata map attached to the built transaction.
  const signed = addVKeyWitnessSetToTransaction(unsignedHex, witnessHex);
  if (readAnchorTxBodyHash(signed) !== expectedTxHash) {
    throw new Error("Signed anchor transaction altered the transaction body.");
  }
  return signed;
}

export async function buildAnchorTx(input: {
  signerAddress: string;
  coins: Coin[];
  params: Awaited<ReturnType<ChainProvider["params"]>>;
  expiresSlot: number;
  batchId: string;
  eventCount: number;
  merkleRoot: string;
  manifestDigest: string;
  previousBatchRoot: string | null;
}) {
  const signer = paymentAddress(input.signerAddress);
  if (!signer?.credentialHash || !input.coins.length || input.coins.some((c) => c.address !== signer.address)) {
    throw new SocialFailure(409, "NO_PREPROD_INPUTS", "No matching spendable Preprod inputs were found for the anchor signer key.");
  }

  const metaPayload = buildAnchorChainMetadata({
    batchId: input.batchId,
    eventCount: input.eventCount,
    merkleRoot: input.merkleRoot,
    manifestDigest: input.manifestDigest,
    previousBatchRoot: input.previousBatchRoot,
  });

  const minLovelace = minCoin(output({ address: signer.address, value: { lovelace: 1_000_000n } }), input.params);

  try {
    const builder = new TxBuilder({ network: "preprod", params: input.params, evaluator: null });
    const built = await builder.build(
      [
        output({ address: signer.address, value: { lovelace: minLovelace } }),
        metadata({ metadataLabel: ANCHOR_METADATA_LABEL, value: metaPayload }),
        validity({ invalidHereafter: input.expiresSlot }),
        networkId({ network: "testnet" }),
      ],
      {
        payer: {
          changeAddress: signer.address,
          utxos: input.coins.map((coin) => ({
            txHash: coin.txHash,
            outputIndex: coin.index,
            address: coin.address,
            value: { ...coin.value, lovelace: coin.value.lovelace },
          })),
        },
      },
    );

    if (built.fee > MAX_ANCHOR_TX_FEE) {
      throw new Error("Anchor transaction fee exceeded safety limit.");
    }
    const txHash = readAnchorTxBodyHash(built.tx);
    if (txHash !== built.txHash) {
      throw new Error("Anchor transaction hash mismatch.");
    }
    const selectedRefs = new Set(built.inputs.map((entry) => refKey({ txHash: entry.txHash, index: entry.outputIndex })));
    if (![...selectedRefs].every((key) => input.coins.some((c) => refKey(c) === key))) {
      throw new Error("Unexpected anchor transaction input selected.");
    }

    return {
      unsigned: built.tx,
      txHash,
      fee: String(built.fee),
      outputLovelace: String(minLovelace),
      expiresSlot: input.expiresSlot,
      metadata: metaPayload,
    };
  } catch (cause) {
    if (cause instanceof SocialFailure) throw cause;
    throw Object.assign(
      new SocialFailure(409, "ANCHOR_BUILD_FAILED", "Could not build the Preprod anchor transaction. Check available ADA UTxOs and fees."),
      { cause },
    );
  }
}

export type AnchorChainVerification = {
  matched: boolean;
  canonicalConfirmed: boolean;
  confirmations: number;
  reason: string | null;
  blockHash: string | null;
  blockHeight: number | null;
};

/**
 * Independently verifies an anchor batch transaction from raw Cardano Preprod
 * chain evidence: tx hash, validity, canonical block, confirmation depth,
 * authorized operator credential on inputs, and exact label-4219707 metadata.
 */
export function verifyAnchorChainEvidence(input: {
  batch: {
    id: string;
    protocolVersion: number;
    networkScope: string;
    merkleRoot: string;
    eventCount: number;
    manifestDigest: string;
    previousBatchRoot: string | null;
    metadataLabel: number;
    anchorTransactionHash: string;
    anchorSignerCredential: string;
  };
  chainTx: AnchorChainTransaction | null;
  canonicalBlock: { hash: string; height: number; slot: number } | null;
  tip: { hash: string; height: number; slot: number };
  confirmationDepth: number;
  allowedOperators: Set<string>;
}): AnchorChainVerification {
  const reject = (reason: string): AnchorChainVerification => ({
    matched: false,
    canonicalConfirmed: false,
    confirmations: 0,
    reason,
    blockHash: null,
    blockHeight: null,
  });

  const { batch, chainTx } = input;
  if (batch.networkScope !== ANCHOR_NETWORK || batch.protocolVersion !== ANCHOR_PROTOCOL_VERSION) {
    return reject("UNSUPPORTED_ANCHOR_SCOPE");
  }
  if (!input.allowedOperators.has(batch.anchorSignerCredential)) {
    return reject("OPERATOR_NOT_AUTHORIZED");
  }
  if (!chainTx) {
    return reject("ANCHOR_TX_NOT_FOUND");
  }
  if (!chainTx.valid || chainTx.hash !== batch.anchorTransactionHash) {
    return reject("ANCHOR_TX_INVALID");
  }

  const canonical =
    input.canonicalBlock !== null &&
    input.canonicalBlock.hash === chainTx.blockHash &&
    input.canonicalBlock.height === chainTx.blockHeight &&
    input.canonicalBlock.slot === chainTx.slot &&
    input.tip.height >= chainTx.blockHeight &&
    input.tip.slot >= chainTx.slot;
  if (!canonical) {
    return reject("BLOCK_NOT_CANONICAL");
  }

  // Verify authorized operator payment key signed the transaction inputs.
  if (
    !chainTx.inputs.length ||
    chainTx.inputs.some((item) => paymentAddress(item.address)?.credentialHash !== batch.anchorSignerCredential)
  ) {
    return reject("OPERATOR_INPUT_MISMATCH");
  }

  // Verify exact application metadata entry under label 4219707.
  const matchingLabels = chainTx.metadataEntries.filter((entry) => entry.label === batch.metadataLabel);
  if (matchingLabels.length !== 1 || !matchingLabels[0].data) {
    return reject("METADATA_MISSING_OR_INVALID");
  }
  const meta = anchorChainMetadataSchema.safeParse(matchingLabels[0].data);
  if (!meta.success) {
    return reject("METADATA_SCHEMA_INVALID");
  }
  const expectedPrev = batch.previousBatchRoot ?? "none";
  if (
    meta.data.p !== ANCHOR_PROTOCOL ||
    meta.data.v !== batch.protocolVersion ||
    meta.data.n !== ANCHOR_NETWORK ||
    meta.data.b !== batch.id ||
    meta.data.c !== batch.eventCount ||
    meta.data.r !== batch.merkleRoot ||
    meta.data.m !== batch.manifestDigest ||
    meta.data.prev !== expectedPrev
  ) {
    return reject("METADATA_COMMITMENT_MISMATCH");
  }

  const confirmations = input.tip.height - chainTx.blockHeight + 1;
  return {
    matched: true,
    canonicalConfirmed: confirmations >= input.confirmationDepth,
    confirmations,
    reason: null,
    blockHash: chainTx.blockHash,
    blockHeight: chainTx.blockHeight,
  };
}
