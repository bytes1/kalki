// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ANCHOR_METADATA_LABEL,
  ANCHOR_NETWORK,
  ANCHOR_PROTOCOL,
  ANCHOR_PROTOCOL_VERSION,
  buildAnchorChainMetadata,
  prepareBatchInput,
} from "@/lib/anchors/contracts";
import {
  buildBatchManifest,
  buildMerkleTree,
  computeInternalHash,
  computeLeafHash,
  generateMerkleProof,
  verifyMerkleProof,
} from "@/lib/anchors/merkle";
import { anchorConfig, isAuthorizedOperatorCredential, type AnchorChainTransaction } from "@/lib/anchors/provider";
import { attachAnchorWitness, buildAnchorTx, verifyAnchorChainEvidence } from "@/lib/anchors/tx";
import { protocol, slot } from "../fixtures/payment";
import { walletFixture } from "../fixtures/wallet";

const BATCH_ID = "550e8400-e29b-41d4-a716-446655440000";
const EVENT_A = createHash("sha256").update("kalki-test-event-1").digest("hex");
const EVENT_B = createHash("sha256").update("kalki-test-event-2").digest("hex");
const EVENT_C = createHash("sha256").update("kalki-test-event-3").digest("hex");
const EVENT_D = createHash("sha256").update("kalki-test-event-4").digest("hex");
const EVENT_E = createHash("sha256").update("kalki-test-event-5").digest("hex");

function nodeSha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("Part 07C Merkle tree, manifest, and Cardano anchor verification", () => {
  it("builds deterministic domain-separated SHA-256 Merkle trees and rejects empty or duplicate batches", () => {
    expect(() => buildMerkleTree([])).toThrow(/empty/i);
    expect(() => buildMerkleTree([EVENT_A, EVENT_A])).toThrow(/duplicate/i);

    // Single-leaf vector: root == SHA-256(0x00 || eventId)
    const single = buildMerkleTree([EVENT_A]);
    const expectedLeafA = nodeSha256(Buffer.concat([Buffer.from([0x00]), Buffer.from(EVENT_A, "hex")]));
    expect(computeLeafHash(EVENT_A)).toBe(expectedLeafA);
    expect(single.root).toBe(expectedLeafA);
    const singleProof = generateMerkleProof(single, 0, { batchId: BATCH_ID });
    expect(singleProof.siblings).toEqual([]);
    expect(verifyMerkleProof(singleProof).valid).toBe(true);

    // Odd-numbered 3-leaf vector: promote leaf 2 unchanged on level 0, then hash(0x01 || H01 || L2)
    const three = buildMerkleTree([EVENT_A, EVENT_B, EVENT_C]);
    const l0 = computeLeafHash(EVENT_A);
    const l1 = computeLeafHash(EVENT_B);
    const l2 = computeLeafHash(EVENT_C);
    const n01 = nodeSha256(Buffer.concat([Buffer.from([0x01]), Buffer.from(l0, "hex"), Buffer.from(l1, "hex")]));
    expect(computeInternalHash(l0, l1)).toBe(n01);
    const expectedThreeRoot = nodeSha256(Buffer.concat([Buffer.from([0x01]), Buffer.from(n01, "hex"), Buffer.from(l2, "hex")]));
    expect(three.root).toBe(expectedThreeRoot);

    for (let i = 0; i < 3; i++) {
      const proof = generateMerkleProof(three, i, { batchId: BATCH_ID });
      expect(verifyMerkleProof(proof).valid).toBe(true);
    }

    // 5-leaf odd-numbered tree
    const five = buildMerkleTree([EVENT_A, EVENT_B, EVENT_C, EVENT_D, EVENT_E]);
    expect(buildMerkleTree([EVENT_A, EVENT_B, EVENT_C, EVENT_D, EVENT_E]).root).toBe(five.root);
    for (let i = 0; i < 5; i++) {
      const proof = generateMerkleProof(five, i, { batchId: BATCH_ID });
      expect(verifyMerkleProof(proof, { expectedRoot: five.root }).valid).toBe(true);
    }

    // Canonical manifest digest is deterministic
    const m1 = buildBatchManifest({ batchId: BATCH_ID, previousBatchRoot: null, tree: three });
    const m2 = buildBatchManifest({ batchId: BATCH_ID, previousBatchRoot: null, tree: three });
    expect(m1.digest).toBe(m2.digest);
    expect(m1.digest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects tampered leaves, modified sibling hashes, wrong directions, wrong roots, and mismatched canonical events", () => {
    const tree = buildMerkleTree([EVENT_A, EVENT_B, EVENT_C]);
    const proof = generateMerkleProof(tree, 1, { batchId: BATCH_ID });
    expect(verifyMerkleProof(proof).valid).toBe(true);

    // Modified leaf eventId
    expect(verifyMerkleProof({ ...proof, eventId: EVENT_D }).valid).toBe(false);
    // Modified leafHash
    expect(verifyMerkleProof({ ...proof, leafHash: "ff".repeat(32) }).valid).toBe(false);
    // Modified sibling hash
    expect(verifyMerkleProof({
      ...proof,
      siblings: proof.siblings.map((s, idx) => (idx === 0 ? { ...s, hash: "00".repeat(32) } : s)),
    }).valid).toBe(false);
    // Invalid proof direction
    expect(verifyMerkleProof({
      ...proof,
      siblings: proof.siblings.map((s, idx) => (idx === 0 ? { ...s, position: s.position === "left" ? "right" : "left" } : s)),
    }).valid).toBe(false);
    // Wrong expected on-chain root
    expect(verifyMerkleProof(proof, { expectedRoot: "aa".repeat(32) }).valid).toBe(false);
    // Wrong eventCount or leafIndex
    expect(verifyMerkleProof({ ...proof, eventCount: 2 }).valid).toBe(false);
    expect(verifyMerkleProof({ ...proof, eventCount: 5 }).valid).toBe(false);
    expect(verifyMerkleProof({ ...proof, leafIndex: 0 }).valid).toBe(false);
    // Unsupported protocolVersion
    expect(verifyMerkleProof({ ...proof, protocolVersion: 2 }).valid).toBe(false);
    // Canonical event mismatch
    expect(verifyMerkleProof(proof, { canonicalEvent: '{"tampered":true}' }).valid).toBe(false);
    const canonical = "kalki-test-event-2";
    expect(verifyMerkleProof(proof, { canonicalEvent: canonical }).valid).toBe(true);
  });

  it("builds a Cardano metadata anchor tx, attaches operator witness, and enforces strict on-chain verification", async () => {
    const operator = walletFixture();
    const attacker = walletFixture();
    const allowed = new Set([operator.hash]);
    expect(isAuthorizedOperatorCredential(operator.hash, allowed)).toBe(true);
    expect(isAuthorizedOperatorCredential(attacker.hash, allowed)).toBe(false);
    expect(prepareBatchInput.safeParse({ signerAddress: walletFixture("payment", 1).address }).success).toBe(false);

    // Fails closed if ANCHOR_OPERATOR_CREDENTIALS is unconfigured
    expect(anchorConfig().operatorCredentials.size).toBe(0);

    const tree = buildMerkleTree([EVENT_A, EVENT_B, EVENT_C]);
    const { digest } = buildBatchManifest({ batchId: BATCH_ID, previousBatchRoot: null, tree });
    const coin = { txHash: "11".repeat(32), index: 0, address: operator.address, value: { lovelace: 10_000_000n } };
    const built = await buildAnchorTx({
      signerAddress: operator.address,
      coins: [coin],
      params: await protocol(),
      expiresSlot: slot,
      batchId: BATCH_ID,
      eventCount: tree.eventCount,
      merkleRoot: tree.root,
      manifestDigest: digest,
      previousBatchRoot: null,
    });
    expect(BigInt(built.fee)).toBeGreaterThan(0n);

    // Witness verification preserves metadata & blocks unauthorized signer
    const signedHex = attachAnchorWitness(built.unsigned, operator.witness(built.txHash), built.txHash, operator.hash);
    expect(signedHex.length).toBeGreaterThan(built.unsigned.length);
    expect(() => attachAnchorWitness(built.unsigned, attacker.witness(built.txHash), built.txHash, operator.hash)).toThrow();

    const meta = buildAnchorChainMetadata({
      batchId: BATCH_ID,
      eventCount: tree.eventCount,
      merkleRoot: tree.root,
      manifestDigest: digest,
      previousBatchRoot: null,
    });
    const blockHash = "77".repeat(32);
    const chainTx: AnchorChainTransaction = {
      hash: built.txHash,
      valid: true,
      blockHash,
      blockHeight: 500,
      slot: slot - 5,
      fee: built.fee,
      inputs: [coin],
      outputs: [{ txHash: built.txHash, index: 0, address: operator.address, value: { lovelace: 9_000_000n } }],
      metadataEntries: [{ label: ANCHOR_METADATA_LABEL, data: meta }],
    };
    const canonicalBlock = { hash: blockHash, height: 500, slot: slot - 5 };
    const tip = { hash: "88".repeat(32), height: 502, slot };
    const batch = {
      id: BATCH_ID,
      protocolVersion: ANCHOR_PROTOCOL_VERSION,
      networkScope: ANCHOR_NETWORK,
      merkleRoot: tree.root,
      eventCount: tree.eventCount,
      manifestDigest: digest,
      previousBatchRoot: null,
      metadataLabel: ANCHOR_METADATA_LABEL,
      anchorTransactionHash: built.txHash,
      anchorSignerCredential: operator.hash,
    };

    // Valid confirmed anchor
    expect(verifyAnchorChainEvidence({
      batch, chainTx, canonicalBlock, tip, confirmationDepth: 3, allowedOperators: allowed,
    })).toMatchObject({ matched: true, canonicalConfirmed: true, confirmations: 3, blockHeight: 500 });

    // Below confirmation threshold -> matched but not canonicalConfirmed
    expect(verifyAnchorChainEvidence({
      batch, chainTx, canonicalBlock, tip: { ...tip, height: 501 }, confirmationDepth: 3, allowedOperators: allowed,
    })).toMatchObject({ matched: true, canonicalConfirmed: false, confirmations: 2 });

    // Incorrect metadata root
    expect(verifyAnchorChainEvidence({
      batch,
      chainTx: { ...chainTx, metadataEntries: [{ label: ANCHOR_METADATA_LABEL, data: { ...meta, r: "ff".repeat(32) } }] },
      canonicalBlock, tip, confirmationDepth: 3, allowedOperators: allowed,
    })).toMatchObject({ matched: false, reason: "METADATA_COMMITMENT_MISMATCH" });

    // Incorrect metadata version
    expect(verifyAnchorChainEvidence({
      batch,
      chainTx: {
        ...chainTx,
        metadataEntries: [{ label: ANCHOR_METADATA_LABEL, data: { ...meta, v: 2 as unknown as 1 } }],
      },
      canonicalBlock, tip, confirmationDepth: 3, allowedOperators: allowed,
    })).toMatchObject({ matched: false, reason: "METADATA_SCHEMA_INVALID" });

    // Incorrect manifest digest
    expect(verifyAnchorChainEvidence({
      batch,
      chainTx: { ...chainTx, metadataEntries: [{ label: ANCHOR_METADATA_LABEL, data: { ...meta, m: "ee".repeat(32) } }] },
      canonicalBlock, tip, confirmationDepth: 3, allowedOperators: allowed,
    })).toMatchObject({ matched: false, reason: "METADATA_COMMITMENT_MISMATCH" });

    // Unauthorized operator credential or wrong tx signer input
    expect(verifyAnchorChainEvidence({
      batch, chainTx, canonicalBlock, tip, confirmationDepth: 3, allowedOperators: new Set([attacker.hash]),
    })).toMatchObject({ matched: false, reason: "OPERATOR_NOT_AUTHORIZED" });
    expect(verifyAnchorChainEvidence({
      batch,
      chainTx: { ...chainTx, inputs: [{ ...coin, address: attacker.address }] },
      canonicalBlock, tip, confirmationDepth: 3, allowedOperators: allowed,
    })).toMatchObject({ matched: false, reason: "OPERATOR_INPUT_MISMATCH" });

    // Wrong network
    expect(verifyAnchorChainEvidence({
      batch: { ...batch, networkScope: "preview" },
      chainTx, canonicalBlock, tip, confirmationDepth: 3, allowedOperators: allowed,
    })).toMatchObject({ matched: false, reason: "UNSUPPORTED_ANCHOR_SCOPE" });

    // Non-canonical block (reorg/rollback)
    expect(verifyAnchorChainEvidence({
      batch, chainTx, canonicalBlock: { ...canonicalBlock, hash: "dd".repeat(32) }, tip, confirmationDepth: 3, allowedOperators: allowed,
    })).toMatchObject({ matched: false, reason: "BLOCK_NOT_CANONICAL" });

    // Unconfirmed / missing transaction
    expect(verifyAnchorChainEvidence({
      batch, chainTx: null, canonicalBlock: null, tip, confirmationDepth: 3, allowedOperators: allowed,
    })).toMatchObject({ matched: false, reason: "ANCHOR_TX_NOT_FOUND" });
    expect(ANCHOR_PROTOCOL).toBe("kalki-anchor");
  });
});
