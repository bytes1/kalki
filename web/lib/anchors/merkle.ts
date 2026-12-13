import { sha256 } from "@noble/hashes/sha2.js";
import { hex } from "@scure/base";
import { canonicalJson } from "@/lib/social-signing/canonical";
import {
  ANCHOR_HASH_ALGORITHM,
  ANCHOR_NETWORK,
  ANCHOR_PROTOCOL,
  ANCHOR_PROTOCOL_VERSION,
  batchManifestSchema,
  merkleProofSchema,
  sha256Hex,
  type BatchManifest,
  type MerkleInclusionProof,
  type MerkleSibling,
} from "./contracts";

const LEAF_PREFIX = new Uint8Array([0x00]);
const INTERNAL_PREFIX = new Uint8Array([0x01]);

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function sha256Utf8(text: string): string {
  return hex.encode(sha256(new TextEncoder().encode(text)));
}

/**
 * Domain-separated leaf hash:
 * `SHA-256(0x00 || 32-byte event commitment)` where event commitment is the
 * SHA-256 digest of the canonical UTF-8 signed event JSON (`eventId`).
 */
export function computeLeafHash(eventId: string): string {
  const safeId = sha256Hex.parse(eventId);
  return hex.encode(sha256(concatBytes(LEAF_PREFIX, hex.decode(safeId))));
}

/**
 * Domain-separated internal node hash:
 * `SHA-256(0x01 || 32-byte left child || 32-byte right child)`.
 */
export function computeInternalHash(leftHex: string, rightHex: string): string {
  const left = hex.decode(sha256Hex.parse(leftHex));
  const right = hex.decode(sha256Hex.parse(rightHex));
  return hex.encode(sha256(concatBytes(INTERNAL_PREFIX, left, right)));
}

export type BuiltMerkleTree = {
  root: string;
  eventCount: number;
  leaves: { index: number; eventId: string; leafHash: string }[];
  levels: string[][];
};

/**
 * Builds a deterministic, version-1 Kalki SHA-256 Merkle tree.
 * - Empty input is rejected.
 * - Single leaf yields `root = leafHash(eventIds[0])` (still domain-separated via 0x00).
 * - Odd level lengths promote the unpaired rightmost node directly to the next level
 *   (avoiding duplicate-last-leaf second-preimage ambiguity).
 */
export function buildMerkleTree(eventIds: readonly string[]): BuiltMerkleTree {
  if (eventIds.length === 0) {
    throw new Error("Cannot construct a Merkle tree for an empty batch.");
  }
  const seen = new Set<string>();
  const leaves = eventIds.map((eventId, index) => {
    const safeId = sha256Hex.parse(eventId);
    if (seen.has(safeId)) {
      throw new Error("Duplicate eventId in Merkle batch: " + safeId);
    }
    seen.add(safeId);
    return { index, eventId: safeId, leafHash: computeLeafHash(safeId) };
  });

  const levels: string[][] = [leaves.map((leaf) => leaf.leafHash)];
  while (levels[levels.length - 1].length > 1) {
    const current = levels[levels.length - 1];
    const next: string[] = [];
    for (let i = 0; i < current.length; i += 2) {
      if (i + 1 < current.length) {
        next.push(computeInternalHash(current[i], current[i + 1]));
      } else {
        // Odd trailing node promoted unchanged to the next level.
        next.push(current[i]);
      }
    }
    levels.push(next);
  }

  return {
    root: levels[levels.length - 1][0],
    eventCount: leaves.length,
    leaves,
    levels,
  };
}

/**
 * Computes the exact deterministic sequence of sibling directions (`"left"` / `"right"`)
 * for a given `(leafIndex, eventCount)` under the promote-odd-node tree rule.
 */
export function expectedProofDirections(leafIndex: number, eventCount: number): ("left" | "right")[] {
  if (!Number.isSafeInteger(eventCount) || eventCount < 1 || !Number.isSafeInteger(leafIndex) || leafIndex < 0 || leafIndex >= eventCount) {
    throw new Error("Invalid leafIndex or eventCount.");
  }
  const dirs: ("left" | "right")[] = [];
  let idx = leafIndex;
  let width = eventCount;
  while (width > 1) {
    if (idx % 2 === 1) {
      dirs.push("left");
    } else if (idx + 1 < width) {
      dirs.push("right");
    }
    idx = Math.floor(idx / 2);
    width = Math.ceil(width / 2);
  }
  return dirs;
}

export function generateMerkleProof(
  tree: BuiltMerkleTree,
  leafIndex: number,
  meta: { batchId: string; transactionHash?: string | null },
): MerkleInclusionProof {
  if (!Number.isSafeInteger(leafIndex) || leafIndex < 0 || leafIndex >= tree.eventCount) {
    throw new Error("Leaf index out of range.");
  }
  const leaf = tree.leaves[leafIndex];
  const siblings: MerkleSibling[] = [];
  let idx = leafIndex;
  for (let levelIndex = 0; levelIndex < tree.levels.length - 1; levelIndex++) {
    const level = tree.levels[levelIndex];
    if (idx % 2 === 1) {
      siblings.push({ position: "left", hash: level[idx - 1] });
    } else if (idx + 1 < level.length) {
      siblings.push({ position: "right", hash: level[idx + 1] });
    }
    idx = Math.floor(idx / 2);
  }

  return merkleProofSchema.parse({
    protocol: ANCHOR_PROTOCOL,
    protocolVersion: ANCHOR_PROTOCOL_VERSION,
    network: ANCHOR_NETWORK,
    hashAlgorithm: ANCHOR_HASH_ALGORITHM,
    eventId: leaf.eventId,
    batchId: meta.batchId,
    leafIndex,
    eventCount: tree.eventCount,
    leafHash: leaf.leafHash,
    merkleRoot: tree.root,
    siblings,
    transactionHash: meta.transactionHash ?? null,
  });
}

export type LocalProofVerification = {
  valid: boolean;
  computedLeafHash: string | null;
  computedRoot: string | null;
  canonicalMatchesEventId: boolean | null;
  error: string | null;
};

/**
 * Independent mathematical Merkle inclusion verifier. Works identically in
 * Node.js and in the browser with zero database access.
 */
export function verifyMerkleProof(
  input: unknown,
  options: { expectedRoot?: string; canonicalEvent?: string } = {},
): LocalProofVerification {
  const fail = (error: string): LocalProofVerification => ({
    valid: false,
    computedLeafHash: null,
    computedRoot: null,
    canonicalMatchesEventId: null,
    error,
  });

  const parsed = merkleProofSchema.safeParse(input);
  if (!parsed.success) {
    return fail("Proof structure or protocol version is invalid.");
  }
  const proof = parsed.data;
  if (proof.leafIndex >= proof.eventCount) {
    return fail("Leaf index exceeds batch event count.");
  }

  const canonicalToCheck = options.canonicalEvent ?? proof.canonical;
  let canonicalMatchesEventId: boolean | null = null;
  if (canonicalToCheck !== undefined) {
    const computedEventId = sha256Utf8(canonicalToCheck);
    canonicalMatchesEventId = computedEventId === proof.eventId;
    if (!canonicalMatchesEventId) {
      return {
        valid: false,
        computedLeafHash: null,
        computedRoot: null,
        canonicalMatchesEventId: false,
        error: "Canonical event bytes do not hash to the proof eventId.",
      };
    }
  }

  const computedLeafHash = computeLeafHash(proof.eventId);
  if (computedLeafHash !== proof.leafHash) {
    return {
      valid: false,
      computedLeafHash,
      computedRoot: null,
      canonicalMatchesEventId,
      error: "Leaf hash does not match SHA-256(0x00 || eventId).",
    };
  }

  const expectedDirs = expectedProofDirections(proof.leafIndex, proof.eventCount);
  if (proof.siblings.length !== expectedDirs.length) {
    return {
      valid: false,
      computedLeafHash,
      computedRoot: null,
      canonicalMatchesEventId,
      error: "Sibling proof length does not match leaf position and batch event count.",
    };
  }

  let current = computedLeafHash;
  for (let i = 0; i < proof.siblings.length; i++) {
    const step = proof.siblings[i];
    if (step.position !== expectedDirs[i]) {
      return {
        valid: false,
        computedLeafHash,
        computedRoot: null,
        canonicalMatchesEventId,
        error: `Proof direction mismatch at depth ${i}.`,
      };
    }
    current = step.position === "left"
      ? computeInternalHash(step.hash, current)
      : computeInternalHash(current, step.hash);
  }

  if (current !== proof.merkleRoot) {
    return {
      valid: false,
      computedLeafHash,
      computedRoot: current,
      canonicalMatchesEventId,
      error: "Reconstructed Merkle root does not match proof merkleRoot.",
    };
  }

  if (options.expectedRoot && current !== options.expectedRoot) {
    return {
      valid: false,
      computedLeafHash,
      computedRoot: current,
      canonicalMatchesEventId,
      error: "Reconstructed Merkle root does not match expected on-chain root.",
    };
  }

  return {
    valid: true,
    computedLeafHash,
    computedRoot: current,
    canonicalMatchesEventId,
    error: null,
  };
}

export function buildBatchManifest(input: {
  batchId: string;
  previousBatchRoot: string | null;
  tree: BuiltMerkleTree;
}): { manifest: BatchManifest; canonical: string; digest: string } {
  const manifest = batchManifestSchema.parse({
    protocol: ANCHOR_PROTOCOL,
    version: ANCHOR_PROTOCOL_VERSION,
    network: ANCHOR_NETWORK,
    batchId: input.batchId,
    hashAlgorithm: ANCHOR_HASH_ALGORITHM,
    merkleRoot: input.tree.root,
    eventCount: input.tree.eventCount,
    previousBatchRoot: input.previousBatchRoot,
    leaves: input.tree.leaves,
  });
  const canonical = canonicalJson(manifest);
  const digest = sha256Utf8(canonical);
  return { manifest, canonical, digest };
}
