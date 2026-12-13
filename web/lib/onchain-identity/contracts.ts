import { blake2b } from "@noble/hashes/blake2.js";
import { hex } from "@scure/base";
import { z } from "zod";
import { outputRef, paymentAddress, proofInput, refKey, txHash } from "@/lib/payments/contracts";
import { publicId, safeText } from "@/lib/social-signing/validation";

export const CIP68_VERSION = 1 as const;
export const CIP68_LABEL_100 = "000643b0";
export const CIP68_LABEL_222 = "000de140";
export const PROFILE_SUFFIX_DOMAIN = "kalki.profile.v1:";
export const OWNERSHIP_FRESHNESS_MS = 5 * 60 * 1000;
export const MIN_COLLATERAL_LOVELACE = 2_000_000n;

export const policyIdFormat = z.string().regex(/^[a-f0-9]{56}$/);
export const assetUnit120 = z.string().regex(/^[a-f0-9]{120}$/);
export const avatarCidFormat = z.string().regex(/^[A-Za-z0-9]{10,128}$/);

export const onchainProfileStatuses = [
  "awaiting_approval", "submission_uncertain", "pending", "confirmed", "ownership_unverified", "failed",
] as const;
export type OnchainProfileStatus = (typeof onchainProfileStatuses)[number];
export type OwnershipState = "pending" | "verified" | "transferred" | "unverified";

export const onchainUpdateStatuses = [
  "awaiting_approval", "submission_uncertain", "pending", "confirmed", "failed",
] as const;
export type OnchainUpdateStatus = (typeof onchainUpdateStatuses)[number];

/**
 * Deterministic 28-byte asset-name suffix derived from the stable Kalki public
 * profile ID. Combined with a 4-byte CIP-67 label, the full asset name is
 * always 32 bytes (Cardano's maximum asset-name length).
 */
export function profileAssetSuffix(profileId: string): string {
  const bytes = new TextEncoder().encode(PROFILE_SUFFIX_DOMAIN + profileId);
  return hex.encode(blake2b(bytes, { dkLen: 28 }));
}

export function referenceAssetName(profileId: string): string {
  return CIP68_LABEL_100 + profileAssetSuffix(profileId);
}

export function userAssetName(profileId: string): string {
  return CIP68_LABEL_222 + profileAssetSuffix(profileId);
}

export function profileAssetUnits(policyId: string, profileId: string) {
  const refName = referenceAssetName(profileId);
  const userName = userAssetName(profileId);
  return {
    referenceAssetName: refName,
    userAssetName: userName,
    referenceAssetUnit: policyId + refName,
    userAssetUnit: policyId + userName,
  };
}

export const publicOnchainMetadataSchema = z.strictObject({
  name: z.string().min(1).max(60).refine((v) => safeText(v) && !/[\r\n\t]/.test(v)),
  profileId: publicId,
  username: z.string().regex(/^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$/),
  url: z.string().min(8).max(180).refine((v) => safeText(v) && /^https?:\/\//.test(v) && URL.canParse(v)),
  metadataVersion: z.number().int().min(1).max(1_000_000),
  description: z.string().max(280).refine(safeText).optional(),
  avatarCid: avatarCidFormat.optional(),
  image: z.string().min(1).max(140).refine(safeText).optional(),
});
export type PublicOnchainMetadata = z.infer<typeof publicOnchainMetadataSchema>;

export function buildPublicProfileMetadata(input: {
  profileId: string;
  handle: string;
  displayName: string;
  bio: string;
  origin: string;
  metadataVersion: number;
  avatarCid?: string;
}): PublicOnchainMetadata {
  const description = input.bio.trim();
  const avatarCid = input.avatarCid?.trim() || undefined;
  return publicOnchainMetadataSchema.parse({
    name: input.displayName.trim(),
    profileId: input.profileId,
    username: input.handle,
    url: `${input.origin}/u/${input.handle}`,
    metadataVersion: input.metadataVersion,
    ...(description ? { description } : {}),
    ...(avatarCid ? { avatarCid, image: `ipfs://${avatarCid}` } : {}),
  });
}

export function metadataNeedsSync(
  onchain: PublicOnchainMetadata,
  current: { displayName: string; bio: string; handle: string; origin: string },
): boolean {
  const expectedUrl = `${current.origin}/u/${current.handle}`;
  const currentDesc = current.bio.trim() || undefined;
  return (
    onchain.name !== current.displayName.trim() ||
    onchain.username !== current.handle ||
    onchain.url !== expectedUrl ||
    (onchain.description || undefined) !== currentDesc
  );
}

const uniqueRefs = z.array(outputRef).min(1).max(32).refine((refs) =>
  new Set(refs.map(refKey)).size === refs.length, "Duplicate transaction inputs.");

export const onchainChallengeInput = z.strictObject({
  action: z.enum(["mint", "update"]),
  ownerAddress: z.string().max(160).refine((value) => paymentAddress(value)?.address === value,
    "Choose a supported key-controlled Cardano Preprod payment address."),
});

export const onchainMintPrepareInput = z.strictObject({
  challengeId: publicId,
  identity: proofInput,
  payment: proofInput.optional(),
  seed: outputRef,
  inputs: uniqueRefs,
  collateral: outputRef,
  avatarCid: avatarCidFormat.optional(),
});

export const onchainUpdatePrepareInput = z.strictObject({
  challengeId: publicId,
  identity: proofInput,
  payment: proofInput.optional(),
  inputs: uniqueRefs,
  collateral: outputRef,
  avatarCid: avatarCidFormat.optional(),
});

export const onchainWitnessInput = z.strictObject({
  witness: z.string().max(8192).regex(/^(?:[a-f0-9]{2})+$/i),
});

export const onchainSubmittedInput = z.strictObject({
  hash: txHash,
});

export function preprodTxExplorer(hash: string) {
  return "https://preprod.cardanoscan.io/transaction/" + txHash.parse(hash);
}

export function preprodPolicyExplorer(policyId: string) {
  return "https://preprod.cardanoscan.io/tokenPolicy/" + policyIdFormat.parse(policyId);
}

export function preprodAssetExplorer(unit: string) {
  return "https://preprod.cardanoscan.io/token/" + assetUnit120.parse(unit);
}

export type OnchainUpdateView = {
  id: string;
  targetVersion: number;
  ownerAddress: string;
  txHash: string;
  fee: string;
  lockedLovelace: string;
  expiresAt: string;
  status: OnchainUpdateStatus;
  confirmations: number;
  requiredConfirmations: number;
  metadataSnapshot: PublicOnchainMetadata;
};

export type OnchainProfileView = {
  id: string;
  profileId: string;
  networkScope: "preprod";
  policyId: string;
  referenceAssetUnit: string;
  userAssetUnit: string;
  metadataScriptHash: string;
  metadataScriptAddress: string;
  seedTransactionHash: string;
  seedOutputIndex: number;
  ownerAddress: string;
  ownerPaymentCredential: string;
  mintTransactionHash: string;
  mintFee: string;
  lockedLovelace: string;
  userOutputLovelace: string;
  expiresAt: string;
  metadataVersion: number;
  onchainMetadata: PublicOnchainMetadata;
  status: OnchainProfileStatus;
  ownershipState: OwnershipState;
  badgeVerified: boolean;
  stale: boolean;
  needsSync: boolean;
  confirmations: number;
  requiredConfirmations: number;
  blockHeight: number | null;
  blockHash: string | null;
  verifiedAt: string | null;
  ownershipCheckedAt: string | null;
  createdAt: string;
  pendingUpdate: OnchainUpdateView | null;
};

export type PublicOnchainIdentity = {
  networkScope: "preprod";
  status: OnchainProfileStatus;
  ownershipState: OwnershipState;
  badgeVerified: boolean;
  stale: boolean;
  policyId: string;
  referenceAssetUnit: string;
  userAssetUnit: string;
  metadataScriptAddress: string;
  mintTransactionHash: string;
  metadataVersion: number;
  onchainMetadata: PublicOnchainMetadata;
  confirmations: number;
  requiredConfirmations: number;
  verifiedAt: string | null;
  ownershipCheckedAt: string | null;
};

export type OnchainConfigView = {
  enabled: boolean;
  blueprintReady: boolean;
  providerReady: boolean;
  confirmations: number | null;
  metadataScriptAddress: string | null;
  metadataScriptHash: string | null;
};
