import { z } from "zod";
import { outputRef, paymentAddress, proofInput, refKey, txHash } from "@/lib/payments/contracts";
import { publicId } from "@/lib/social-signing/validation";

export const ANCHOR_PROTOCOL = "kalki-anchor" as const;
export const ANCHOR_PROTOCOL_VERSION = 1 as const;
export const ANCHOR_HASH_ALGORITHM = "sha256" as const;
export const ANCHOR_NETWORK = "preprod" as const;

/**
 * Documented application-specific Cardano transaction metadata label for Kalki
 * event anchoring (selected outside reserved CIP labels such as 674/721/777/1694).
 * This is a Kalki MVP label, not an officially registered Cardano CIP standard.
 */
export const ANCHOR_METADATA_LABEL = 4219707;
export const DEFAULT_MAX_BATCH_SIZE = 100;
export const MAX_ALLOWED_BATCH_SIZE = 100;

export const EXPORTABLE_ANCHOR_EVENT_TYPES = [
  "publication.create",
  "publication.edit",
  "publication.delete",
  "reply.create",
  "reaction.like",
  "reaction.unlike",
  "follow.create",
  "follow.delete",
  "repost.create",
  "repost.delete",
  "publication.quote",
] as const;
export type ExportableAnchorEventType = (typeof EXPORTABLE_ANCHOR_EVENT_TYPES)[number];

export const anchorBatchStatuses = [
  "prepared",
  "awaiting_approval",
  "submission_uncertain",
  "submitted",
  "included",
  "confirmed",
  "failed",
  "reconciliation_required",
] as const;
export type AnchorBatchStatus = (typeof anchorBatchStatuses)[number];

export const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);
export const credentialHashHex = z.string().regex(/^[a-f0-9]{56}$/);

export const merkleSiblingSchema = z.strictObject({
  position: z.enum(["left", "right"]),
  hash: sha256Hex,
});
export type MerkleSibling = z.infer<typeof merkleSiblingSchema>;

export const merkleProofSchema = z.strictObject({
  protocol: z.literal(ANCHOR_PROTOCOL).optional().default(ANCHOR_PROTOCOL),
  protocolVersion: z.literal(ANCHOR_PROTOCOL_VERSION),
  network: z.literal(ANCHOR_NETWORK).optional().default(ANCHOR_NETWORK),
  hashAlgorithm: z.literal(ANCHOR_HASH_ALGORITHM).optional().default(ANCHOR_HASH_ALGORITHM),
  eventId: sha256Hex,
  batchId: publicId,
  leafIndex: z.number().int().min(0).max(9_999),
  eventCount: z.number().int().min(1).max(10_000),
  leafHash: sha256Hex,
  merkleRoot: sha256Hex,
  siblings: z.array(merkleSiblingSchema).max(20),
  transactionHash: txHash.nullable().optional(),
  canonical: z.string().max(24_576).optional(),
});
export type MerkleInclusionProof = z.infer<typeof merkleProofSchema>;

export const batchManifestLeafSchema = z.strictObject({
  index: z.number().int().min(0).max(9_999),
  eventId: sha256Hex,
  leafHash: sha256Hex,
});

export const batchManifestSchema = z.strictObject({
  protocol: z.literal(ANCHOR_PROTOCOL),
  version: z.literal(ANCHOR_PROTOCOL_VERSION),
  network: z.literal(ANCHOR_NETWORK),
  batchId: publicId,
  hashAlgorithm: z.literal(ANCHOR_HASH_ALGORITHM),
  merkleRoot: sha256Hex,
  eventCount: z.number().int().min(1).max(10_000),
  previousBatchRoot: sha256Hex.nullable(),
  leaves: z.array(batchManifestLeafSchema).min(1).max(10_000),
});
export type BatchManifest = z.infer<typeof batchManifestSchema>;

/**
 * Cardano transaction metadata payload attached under label `4219707`.
 * Every text field is strictly <= 64 bytes to comply with Cardano metadata limits.
 */
export const anchorChainMetadataSchema = z.strictObject({
  p: z.literal(ANCHOR_PROTOCOL),
  v: z.literal(ANCHOR_PROTOCOL_VERSION),
  n: z.literal(ANCHOR_NETWORK),
  b: publicId,
  c: z.number().int().min(1).max(10_000),
  r: sha256Hex,
  m: sha256Hex,
  prev: z.union([z.literal("none"), sha256Hex]),
});
export type AnchorChainMetadata = z.infer<typeof anchorChainMetadataSchema>;

export function buildAnchorChainMetadata(input: {
  batchId: string;
  eventCount: number;
  merkleRoot: string;
  manifestDigest: string;
  previousBatchRoot: string | null;
}): AnchorChainMetadata {
  return anchorChainMetadataSchema.parse({
    p: ANCHOR_PROTOCOL,
    v: ANCHOR_PROTOCOL_VERSION,
    n: ANCHOR_NETWORK,
    b: input.batchId,
    c: input.eventCount,
    r: input.merkleRoot,
    m: input.manifestDigest,
    prev: input.previousBatchRoot ?? "none",
  });
}

const uniqueRefs = z.array(outputRef).min(1).max(32).refine(
  (refs) => new Set(refs.map(refKey)).size === refs.length,
  "Duplicate transaction inputs.",
);

export const prepareBatchInput = z.strictObject({
  maxEvents: z.number().int().min(1).max(MAX_ALLOWED_BATCH_SIZE).optional(),
  signerAddress: z.string().max(160).refine(
    (value) => paymentAddress(value)?.address === value,
    "Choose a supported key-controlled Cardano Preprod payment address.",
  ),
});

export const bindBatchInput = z.strictObject({
  proof: proofInput,
  inputs: uniqueRefs,
});

export const reserveBatchInput = z.strictObject({
  witness: z.string().max(4096).regex(/^(?:[a-f0-9]{2})+$/i),
});

export const submittedBatchInput = z.strictObject({
  hash: txHash,
});

export function anchorExplorer(hash: string) {
  return "https://preprod.cardanoscan.io/transaction/" + txHash.parse(hash);
}

export type PublicationAnchorBadge = "signed" | "awaiting_anchor" | "pending" | "anchored";

export type AnchorBatchSummary = {
  id: string;
  protocolVersion: number;
  networkScope: "preprod";
  merkleRoot: string;
  eventCount: number;
  manifestDigest: string;
  previousBatchRoot: string | null;
  metadataLabel: number;
  anchorSignerAddress: string | null;
  anchorSignerCredential: string | null;
  anchorTransactionHash: string | null;
  fee: string | null;
  outputLovelace: string | null;
  status: AnchorBatchStatus;
  confirmations: number;
  requiredConfirmations: number;
  blockHeight: number | null;
  blockHash: string | null;
  createdAt: string;
  submittedAt: string | null;
  confirmedAt: string | null;
};

export type EventVerificationView = {
  eventId: string;
  publicationId: string | null;
  publicationVersion: number | null;
  isLatestVisibleVersion: boolean | null;
  contentDisclosed: boolean;
  commitmentOnly: boolean;
  overallStatus: "anchored" | "pending" | "awaiting_anchor" | "signed" | "unavailable" | "failed";
  checks: {
    eventSignatureValid: boolean;
    delegationCertificateValid: boolean;
    delegationCurrentlyActive: boolean;
    delegationRevokedAt: string | null;
    merkleInclusionValid: boolean | null;
    anchorConfirmedOnchain: boolean | null;
    onchainMetadataVerified: boolean | null;
  };
  limitations: string[];
  proof: MerkleInclusionProof | null;
  batch: AnchorBatchSummary | null;
  publicEvent?: {
    canonical: string;
    signature: string;
    publicKey: string;
    delegationId: string;
    acceptedAt: string;
  };
};
