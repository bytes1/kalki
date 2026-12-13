import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, lte, ne, notInArray, sql } from "drizzle-orm";
import {
  onchainProfileChallenges,
  onchainProfiles,
  onchainProfileUpdates,
  profiles,
  sessions,
} from "@/db/schema";
import type { requireAuthenticatedUser } from "@/lib/auth/current-user";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { parseCardanoAddress } from "@/lib/cardano/address";
import { verifyWalletSignature } from "@/lib/cardano/signatures";
import { paymentAddress, refKey } from "@/lib/payments/contracts";
import { handleFormat, normalizeHandle } from "@/lib/social-signing/contracts";
import { SocialFailure } from "@/lib/social-signing/errors";
import { loadProfileBlueprint, type LoadedProfileBlueprint } from "./blueprint";
import {
  buildPublicProfileMetadata,
  metadataNeedsSync,
  OWNERSHIP_FRESHNESS_MS,
  publicOnchainMetadataSchema,
  type OnchainConfigView,
  type OnchainProfileStatus,
  type OnchainProfileView,
  type OnchainUpdateStatus,
  type OnchainUpdateView,
  type PublicOnchainIdentity,
  type PublicOnchainMetadata,
  type onchainChallengeInput,
  type onchainMintPrepareInput,
  type onchainUpdatePrepareInput,
} from "./contracts";
import { parseCip68ProfileDatumCbor } from "./datum";
import { onchainConfig, type OnchainProvider } from "./provider";
import {
  buildProfileMintTx,
  buildProfileUpdateTx,
  isEligibleCollateral,
  verifyAndAttachPlutusWitness,
  verifyOnchainMintEvidence,
} from "./tx";
import type { z } from "zod";

export type OnchainIdentityActor = Awaited<ReturnType<typeof requireAuthenticatedUser>>;
type ProfileRow = typeof profiles.$inferSelect;
type OnchainRow = typeof onchainProfiles.$inferSelect;
type UpdateRow = typeof onchainProfileUpdates.$inferSelect;

const ACTIVE_UPDATE_STATUSES: OnchainUpdateStatus[] = ["awaiting_approval", "submission_uncertain", "pending"];
const PUBLIC_VISIBLE_STATUSES: OnchainProfileStatus[] = ["submission_uncertain", "pending", "confirmed", "ownership_unverified"];

function parseStoredMetadata(raw: unknown): PublicOnchainMetadata {
  return publicOnchainMetadataSchema.parse(raw);
}

function isOwnershipStale(row: OnchainRow, now = new Date()): boolean {
  if (!row.ownershipCheckedAt) return true;
  return now.getTime() - row.ownershipCheckedAt.getTime() > OWNERSHIP_FRESHNESS_MS;
}

function presentUpdate(row: UpdateRow, depth: number): OnchainUpdateView {
  return {
    id: row.id,
    targetVersion: row.targetVersion,
    ownerAddress: row.ownerAddress,
    txHash: row.txHash,
    fee: row.fee,
    lockedLovelace: row.lockedLovelace,
    expiresAt: row.expiresAt.toISOString(),
    status: row.status,
    confirmations: row.confirmations,
    requiredConfirmations: depth,
    metadataSnapshot: parseStoredMetadata(row.metadataSnapshot),
  };
}

function presentOwn(
  row: OnchainRow,
  profile: ProfileRow,
  origin: string,
  depth: number,
  pendingUpdate: UpdateRow | null,
  now = new Date(),
  overrideStale = false,
): OnchainProfileView {
  const metadata = parseStoredMetadata(row.onchainMetadata);
  const stale = overrideStale || isOwnershipStale(row, now);
  const badgeVerified = row.status === "confirmed" && row.ownershipState === "verified" && !stale;
  return {
    id: row.id,
    profileId: row.profileId,
    networkScope: "preprod",
    policyId: row.policyId,
    referenceAssetUnit: row.referenceAssetUnit,
    userAssetUnit: row.userAssetUnit,
    metadataScriptHash: row.metadataScriptHash,
    metadataScriptAddress: row.metadataScriptAddress,
    seedTransactionHash: row.seedTransactionHash,
    seedOutputIndex: row.seedOutputIndex,
    ownerAddress: row.ownerAddress,
    ownerPaymentCredential: row.ownerPaymentCredential,
    mintTransactionHash: row.mintTransactionHash,
    mintFee: row.mintFee,
    lockedLovelace: row.lockedLovelace,
    userOutputLovelace: row.userOutputLovelace,
    expiresAt: row.expiresAt.toISOString(),
    metadataVersion: row.metadataVersion,
    onchainMetadata: metadata,
    status: overrideStale && row.status === "confirmed" ? "ownership_unverified" : row.status,
    ownershipState: overrideStale && row.ownershipState === "verified" ? "unverified" : row.ownershipState,
    badgeVerified,
    stale,
    needsSync: row.status === "confirmed" && metadataNeedsSync(metadata, {
      displayName: profile.displayName,
      bio: profile.bio,
      handle: profile.handle,
      origin,
    }),
    confirmations: row.confirmations,
    requiredConfirmations: depth,
    blockHeight: row.blockHeight,
    blockHash: row.blockHash,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    ownershipCheckedAt: row.ownershipCheckedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    pendingUpdate: pendingUpdate ? presentUpdate(pendingUpdate, depth) : null,
  };
}

function presentPublic(row: OnchainRow, depth: number, now = new Date(), unavailable = false): PublicOnchainIdentity {
  const stale = unavailable || isOwnershipStale(row, now);
  const effectiveStatus: OnchainProfileStatus =
    unavailable && row.status === "confirmed" ? "ownership_unverified" : row.status;
  const effectiveOwnership =
    unavailable && row.ownershipState === "verified" ? "unverified" : row.ownershipState;
  const badgeVerified = effectiveStatus === "confirmed" && effectiveOwnership === "verified" && !stale;
  return {
    networkScope: "preprod",
    status: effectiveStatus,
    ownershipState: effectiveOwnership,
    badgeVerified,
    stale,
    policyId: row.policyId,
    referenceAssetUnit: row.referenceAssetUnit,
    userAssetUnit: row.userAssetUnit,
    metadataScriptAddress: row.metadataScriptAddress,
    mintTransactionHash: row.mintTransactionHash,
    metadataVersion: row.metadataVersion,
    onchainMetadata: parseStoredMetadata(row.onchainMetadata),
    confirmations: row.confirmations,
    requiredConfirmations: depth,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    ownershipCheckedAt: row.ownershipCheckedAt?.toISOString() ?? null,
  };
}

export function onchainIdentityConfig(): OnchainConfigView {
  const provider = onchainConfig();
  const blueprint = loadProfileBlueprint();
  return {
    enabled: Boolean(provider && blueprint && process.env.DATABASE_URL),
    blueprintReady: Boolean(blueprint),
    providerReady: Boolean(provider),
    confirmations: provider?.depth ?? null,
    metadataScriptAddress: blueprint?.metadataScriptAddress ?? null,
    metadataScriptHash: blueprint?.metadataScriptHash ?? null,
  };
}

export function onchainIdentityService(
  db: AuthDatabase,
  options: {
    origin: string;
    confirmationDepth: number;
    chain: OnchainProvider | null;
    blueprint: LoadedProfileBlueprint | null;
  },
) {
  const { origin, confirmationDepth, chain, blueprint } = options;

  function requireChain(): { chain: OnchainProvider; blueprint: LoadedProfileBlueprint } {
    if (!blueprint) {
      throw new SocialFailure(503, "BLUEPRINT_UNAVAILABLE", "Compiled CIP-68 validator blueprint is unavailable. Build the Aiken contracts first.");
    }
    if (!chain) {
      throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "Cardano Preprod provider credentials are not configured.");
    }
    return { chain, blueprint };
  }

  async function requireProfile(userId: string): Promise<ProfileRow> {
    const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId));
    if (!profile) throw new SocialFailure(409, "PROFILE_REQUIRED", "Create your Kalki public profile first.");
    return profile;
  }

  async function findActiveRegistration(profileId: string): Promise<OnchainRow | null> {
    const [row] = await db
      .select()
      .from(onchainProfiles)
      .where(and(
        eq(onchainProfiles.profileId, profileId),
        eq(onchainProfiles.networkScope, "preprod"),
        ne(onchainProfiles.status, "failed"),
      ))
      .limit(1);
    return row ?? null;
  }

  async function findActiveUpdate(onchainProfileId: string): Promise<UpdateRow | null> {
    const [row] = await db
      .select()
      .from(onchainProfileUpdates)
      .where(and(
        eq(onchainProfileUpdates.onchainProfileId, onchainProfileId),
        notInArray(onchainProfileUpdates.status, ["confirmed", "failed"]),
      ))
      .orderBy(desc(onchainProfileUpdates.createdAt))
      .limit(1);
    return row ?? null;
  }

  async function expireAbandonedDrafts(profileId: string) {
    const now = new Date();
    await db
      .update(onchainProfiles)
      .set({ status: "failed", ownershipState: "unverified", updatedAt: now })
      .where(and(
        eq(onchainProfiles.profileId, profileId),
        eq(onchainProfiles.networkScope, "preprod"),
        eq(onchainProfiles.status, "awaiting_approval"),
        lte(onchainProfiles.expiresAt, now),
      ));
  }

  async function expireAbandonedUpdates(onchainProfileId: string) {
    const now = new Date();
    await db
      .update(onchainProfileUpdates)
      .set({ status: "failed" })
      .where(and(
        eq(onchainProfileUpdates.onchainProfileId, onchainProfileId),
        eq(onchainProfileUpdates.status, "awaiting_approval"),
        lte(onchainProfileUpdates.expiresAt, now),
      ));
  }

  async function ownRegistration(userId: string) {
    const profile = await requireProfile(userId);
    await expireAbandonedDrafts(profile.id);
    const active = await findActiveRegistration(profile.id);
    if (!active) return { registration: null };
    await expireAbandonedUpdates(active.id);
    const pendingUpdate = await findActiveUpdate(active.id);
    return { registration: presentOwn(active, profile, origin, confirmationDepth, pendingUpdate) };
  }

  async function issueChallenge(identity: OnchainIdentityActor, input: z.infer<typeof onchainChallengeInput>) {
    requireChain();
    const profile = await requireProfile(identity.userId);
    const owner = paymentAddress(input.ownerAddress);
    if (!owner?.credentialHash) {
      throw new SocialFailure(400, "INVALID_OWNER_ADDRESS", "Choose a supported key-controlled Cardano Preprod payment address.");
    }
    await expireAbandonedDrafts(profile.id);
    const active = await findActiveRegistration(profile.id);

    if (input.action === "mint") {
      if (active) {
        throw new SocialFailure(
          409,
          "ONCHAIN_PROFILE_EXISTS",
          "This profile already has an active or pending CIP-68 on-chain identity on Preprod. Reconcile or inspect the existing registration instead.",
        );
      }
    } else {
      if (!active || (active.status !== "confirmed" && active.status !== "ownership_unverified")) {
        throw new SocialFailure(409, "ONCHAIN_PROFILE_REQUIRED", "Mint and confirm your CIP-68 on-chain profile before updating on-chain metadata.");
      }
      if (active.ownerPaymentCredential !== owner.credentialHash) {
        throw new SocialFailure(403, "OWNER_CREDENTIAL_MISMATCH", "Connect the original verified Preprod payment key that minted this profile NFT.");
      }
      await expireAbandonedUpdates(active.id);
      const pending = await findActiveUpdate(active.id);
      if (pending) {
        throw new SocialFailure(409, "UPDATE_IN_PROGRESS", "An on-chain metadata update is already awaiting approval or confirmation. Reconcile that transaction first.");
      }
    }

    const id = randomUUID();
    const expiresAt = new Date(Date.now() + 300_000);
    const message = [
      input.action === "mint"
        ? "Authorize CIP-68 on-chain profile mint preparation"
        : "Authorize CIP-68 on-chain profile metadata update",
      "",
      "Domain: kalki.onchain-profile.v1",
      "Action: " + input.action,
      "Origin: " + origin,
      "Network: Cardano Preprod",
      "Public profile: " + profile.id,
      "Username: " + profile.handle,
      "Verified account address: " + identity.verifiedAddress,
      "Owner payment address: " + owner.address,
      "Owner payment credential: " + owner.credentialHash,
      "Challenge: " + id,
      "Expires: " + expiresAt.toISOString(),
      "",
      "This message binds your payment key for transaction preparation. You will review and sign the Cardano transaction separately in your wallet.",
    ].join("\n");

    await db.insert(onchainProfileChallenges).values({
      id,
      sessionId: identity.sessionId,
      profileId: profile.id,
      action: input.action,
      identityAddress: identity.verifiedAddress,
      ownerAddress: owner.address,
      ownerPaymentCredential: owner.credentialHash,
      message,
      expiresAt,
    });
    await db.execute(sql`
      delete from onchain_profile_challenges where id in (
        select id from onchain_profile_challenges where expires_at < now() - interval '1 day'
        order by expires_at limit 40 for update skip locked
      )
    `);
    return {
      challenge: {
        id,
        action: input.action,
        message,
        identityAddress: identity.verifiedAddress,
        ownerAddress: owner.address,
        expiresAt: expiresAt.toISOString(),
      },
    };
  }

  async function verifyChallengeProofs(
    identity: OnchainIdentityActor,
    profileId: string,
    action: "mint" | "update",
    challengeId: string,
    proofs: { identity: { key: string; signature: string }; payment?: { key: string; signature: string } },
  ) {
    const binding = and(
      eq(onchainProfileChallenges.id, challengeId),
      eq(onchainProfileChallenges.sessionId, identity.sessionId),
      eq(onchainProfileChallenges.profileId, profileId),
      eq(onchainProfileChallenges.action, action),
      eq(onchainProfileChallenges.identityAddress, identity.verifiedAddress),
      gt(onchainProfileChallenges.expiresAt, sql`clock_timestamp()`),
      isNull(onchainProfileChallenges.consumedAt),
    );
    const [challenge] = await db.select().from(onchainProfileChallenges).where(binding);
    const accountAddr = parseCardanoAddress(identity.verifiedAddress);
    const ownerAddr = challenge ? paymentAddress(challenge.ownerAddress) : null;
    if (
      !challenge ||
      !challenge.message.split("\n").includes("Origin: " + origin) ||
      !accountAddr ||
      accountAddr.networkId !== 0 ||
      !ownerAddr?.credentialHash ||
      ownerAddr.credentialHash !== challenge.ownerPaymentCredential ||
      !verifyWalletSignature(proofs.identity, challenge.message, accountAddr) ||
      !verifyWalletSignature(proofs.payment ?? proofs.identity, challenge.message, ownerAddr)
    ) {
      throw new SocialFailure(
        403,
        "OWNER_PROOF_INVALID",
        "Fresh wallet approval from your verified account key and Preprod payment key is required.",
      );
    }
    return { challenge, binding, ownerAddr };
  }

  async function prepareMint(identity: OnchainIdentityActor, input: z.infer<typeof onchainMintPrepareInput>) {
    const { chain: provider, blueprint: loaded } = requireChain();
    const profile = await requireProfile(identity.userId);
    const { challenge, binding, ownerAddr } = await verifyChallengeProofs(
      identity, profile.id, "mint", input.challengeId, { identity: input.identity, payment: input.payment },
    );

    const [walletUtxos, protocol, tip] = await Promise.all([
      provider.addressUtxos(ownerAddr.address),
      provider.scriptParams(),
      provider.tip(),
    ]);
    const byRef = new Map(walletUtxos.map((u) => [refKey(u), u]));
    const seed = byRef.get(refKey(input.seed));
    if (!seed) {
      throw new SocialFailure(409, "SEED_UTXO_UNAVAILABLE", "The selected seed UTxO was not found unspent on Cardano Preprod.");
    }
    const collateralUtxo = byRef.get(refKey(input.collateral));
    if (!collateralUtxo || !isEligibleCollateral(collateralUtxo, ownerAddr.address)) {
      throw new SocialFailure(
        409,
        "COLLATERAL_REQUIRED",
        "A pure-ADA collateral UTxO of at least 2 ADA (5 ADA recommended) is required on Preprod. Set collateral in your wallet settings.",
      );
    }
    const fundingUtxos = input.inputs
      .map((ref) => byRef.get(refKey(ref)))
      .filter((u): u is NonNullable<typeof u> => Boolean(u));
    if (!fundingUtxos.length) {
      throw new SocialFailure(409, "NO_PREPROD_INPUTS", "No matching spendable Preprod inputs were found for your payment key.");
    }

    const metadata = buildPublicProfileMetadata({
      profileId: profile.id,
      handle: profile.handle,
      displayName: profile.displayName,
      bio: profile.bio,
      origin,
      metadataVersion: 1,
      avatarCid: input.avatarCid,
    });
    const expiresAt = new Date(Date.now() + 600_000);
    const expiresSlot = tip.slot + 600;

    const built = await buildProfileMintTx({
      blueprint: loaded,
      profileId: profile.id,
      ownerAddress: ownerAddr.address,
      seed,
      fundingUtxos,
      collateralUtxo,
      metadata,
      protocol,
      expiresSlot,
    });

    const saved = await db.transaction(async (tx) => {
      const [session] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(
          eq(sessions.id, identity.sessionId),
          eq(sessions.userId, identity.userId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, sql`clock_timestamp()`),
        ))
        .for("share");
      if (!session) throw new SocialFailure(401, "SESSION_ENDED", "Sign in again to mint an on-chain profile.");

      await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, profile.id)).for("no key update");
      const now = new Date();
      await tx
        .update(onchainProfiles)
        .set({ status: "failed", ownershipState: "unverified", updatedAt: now })
        .where(and(
          eq(onchainProfiles.profileId, profile.id),
          eq(onchainProfiles.networkScope, "preprod"),
          eq(onchainProfiles.status, "awaiting_approval"),
          lte(onchainProfiles.expiresAt, now),
        ));

      const [consumed] = await tx
        .update(onchainProfileChallenges)
        .set({ consumedAt: sql`clock_timestamp()` })
        .where(binding)
        .returning({ id: onchainProfileChallenges.id });
      if (!consumed) {
        throw new SocialFailure(409, "CHALLENGE_USED", "This authorization challenge expired or was already used.");
      }

      const [existing] = await tx
        .select({ id: onchainProfiles.id })
        .from(onchainProfiles)
        .where(and(
          eq(onchainProfiles.profileId, profile.id),
          eq(onchainProfiles.networkScope, "preprod"),
          ne(onchainProfiles.status, "failed"),
        ))
        .limit(1);
      if (existing) {
        throw new SocialFailure(409, "ONCHAIN_PROFILE_EXISTS", "This profile already has an active or pending CIP-68 registration on Preprod.");
      }

      const [created] = await tx
        .insert(onchainProfiles)
        .values({
          profileId: profile.id,
          networkScope: "preprod",
          policyId: built.scripts.policyId,
          referenceAssetUnit: built.scripts.referenceAssetUnit,
          userAssetUnit: built.scripts.userAssetUnit,
          metadataScriptHash: built.scripts.metadataScriptHash,
          metadataScriptAddress: built.scripts.metadataScriptAddress,
          seedTransactionHash: seed.txHash,
          seedOutputIndex: seed.index,
          ownerAddress: ownerAddr.address,
          ownerPaymentCredential: ownerAddr.credentialHash!,
          ownerProof: {
            challengeId: challenge.id,
            message: challenge.message,
            identity: input.identity,
            payment: input.payment ?? input.identity,
          },
          mintTransactionHash: built.txHash,
          unsignedTx: built.unsigned,
          mintFee: built.fee,
          lockedLovelace: built.lockedLovelace,
          userOutputLovelace: built.userOutputLovelace,
          expiresSlot: built.expiresSlot,
          expiresAt,
          metadataVersion: 1,
          onchainMetadata: metadata,
          status: "awaiting_approval",
          ownershipState: "pending",
        })
        .onConflictDoNothing()
        .returning();

      if (!created) {
        throw new SocialFailure(409, "ONCHAIN_PROFILE_EXISTS", "A canonical on-chain profile registration already exists for this profile or seed UTxO.");
      }
      return created;
    });

    return {
      registration: presentOwn(saved, profile, origin, confirmationDepth, null),
      unsigned: built.unsigned,
    };
  }

  async function mintApproval(userId: string) {
    const profile = await requireProfile(userId);
    await expireAbandonedDrafts(profile.id);
    const active = await findActiveRegistration(profile.id);
    if (!active || active.status !== "awaiting_approval" || !active.unsignedTx) {
      throw new SocialFailure(409, "MINT_STATE", "No profile mint transaction is currently awaiting approval.");
    }
    return {
      registration: presentOwn(active, profile, origin, confirmationDepth, null),
      unsigned: active.unsignedTx,
    };
  }

  async function reserveMint(userId: string, witnessHex: string) {
    const { chain: provider } = requireChain();
    const profile = await requireProfile(userId);
    const candidate = await findActiveRegistration(profile.id);
    if (!candidate || candidate.status !== "awaiting_approval" || !candidate.unsignedTx) {
      throw new SocialFailure(409, "MINT_STATE", "This mint transaction can no longer be submitted. Reconcile its stored status.");
    }
    if (candidate.expiresAt <= new Date()) {
      await expireAbandonedDrafts(profile.id);
      throw new SocialFailure(409, "MINT_EXPIRED", "This prepared mint transaction expired. Prepare a new one.");
    }

    let signed: string;
    try {
      signed = verifyAndAttachPlutusWitness(
        candidate.unsignedTx,
        witnessHex,
        candidate.mintTransactionHash,
        candidate.ownerPaymentCredential,
      );
    } catch {
      throw new SocialFailure(403, "INVALID_WITNESS", "The wallet witness does not validly sign the bound mint transaction with the owner payment key.");
    }

    const tip = await provider.tip();
    if (tip.slot + 5 >= candidate.expiresSlot) {
      throw new SocialFailure(409, "MINT_EXPIRED", "The transaction validity window is too close to expiry. Prepare a new mint transaction.");
    }

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(onchainProfiles)
        .where(and(eq(onchainProfiles.id, candidate.id), eq(onchainProfiles.profileId, profile.id)))
        .for("update");
      if (!row || row.status !== "awaiting_approval" || row.mintTransactionHash !== candidate.mintTransactionHash) {
        throw new SocialFailure(409, "MINT_STATE", "This mint transaction was already reserved or cancelled.");
      }
      const [marked] = await tx
        .update(onchainProfiles)
        .set({ status: "submission_uncertain", submittedAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()` })
        .where(eq(onchainProfiles.id, row.id))
        .returning();
      return marked;
    });

    return {
      registration: presentOwn(updated, profile, origin, confirmationDepth, null),
      signed,
    };
  }

  async function markMintSubmitted(userId: string, hash: string) {
    const profile = await requireProfile(userId);
    const active = await findActiveRegistration(profile.id);
    if (!active) throw new SocialFailure(404, "ONCHAIN_PROFILE_NOT_FOUND", "No active on-chain profile registration found.");
    if (active.mintTransactionHash !== hash) {
      throw new SocialFailure(409, "HASH_MISMATCH", "The wallet returned a different transaction hash. Reconcile the original bound transaction hash.");
    }
    if (!["submission_uncertain", "pending", "confirmed", "ownership_unverified"].includes(active.status)) {
      throw new SocialFailure(409, "MINT_STATE", "This mint transaction cannot transition to submitted.");
    }
    const [updated] = await db
      .update(onchainProfiles)
      .set({ status: "pending", updatedAt: sql`clock_timestamp()` })
      .where(and(eq(onchainProfiles.id, active.id), eq(onchainProfiles.status, "submission_uncertain")))
      .returning();
    const row = updated ?? active;
    return { registration: presentOwn(row, profile, origin, confirmationDepth, null) };
  }

  async function cancelMint(userId: string) {
    const profile = await requireProfile(userId);
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(onchainProfiles)
        .where(and(
          eq(onchainProfiles.profileId, profile.id),
          eq(onchainProfiles.networkScope, "preprod"),
          ne(onchainProfiles.status, "failed"),
        ))
        .for("update");
      if (!row) throw new SocialFailure(404, "ONCHAIN_PROFILE_NOT_FOUND", "No active mint draft to cancel.");
      if (row.status !== "awaiting_approval") {
        throw new SocialFailure(409, "MINT_STATE", "A reserved or submitted mint transaction cannot be cancelled; reconcile the original transaction hash.");
      }
      const [cancelled] = await tx
        .update(onchainProfiles)
        .set({ status: "failed", ownershipState: "unverified", updatedAt: sql`clock_timestamp()` })
        .where(eq(onchainProfiles.id, row.id))
        .returning();
      return cancelled;
    });
    return { cancelled: true, id: updated.id };
  }

  async function reconcileRegistration(row: OnchainRow): Promise<OnchainRow> {
    const { chain: provider, blueprint: loaded } = requireChain();
    const now = new Date();

    if (row.status === "awaiting_approval" && row.expiresAt <= now) {
      const [expired] = await db
        .update(onchainProfiles)
        .set({ status: "failed", ownershipState: "unverified", updatedAt: now })
        .where(and(eq(onchainProfiles.id, row.id), eq(onchainProfiles.status, "awaiting_approval")))
        .returning();
      return expired ?? row;
    }
    if (row.status === "awaiting_approval" || row.status === "failed") return row;

    const [mintTx, tip, refHolders, refUtxos, userHolders] = await Promise.all([
      provider.transaction(row.mintTransactionHash),
      provider.tip(),
      provider.assetHolders(row.referenceAssetUnit),
      provider.assetUtxos(row.metadataScriptAddress, row.referenceAssetUnit),
      provider.assetHolders(row.userAssetUnit),
    ]);
    const canonicalBlock = mintTx ? await provider.canonicalBlock(mintTx.blockHeight) : null;

    const outcome = verifyOnchainMintEvidence({
      blueprint: loaded,
      record: row,
      mintTx,
      canonicalBlock,
      tip,
      confirmationDepth,
      refHolders,
      refUtxos,
      userHolders,
    });

    // Also reconcile any active metadata update if present
    const pendingUpdate = await findActiveUpdate(row.id);
    if (pendingUpdate) {
      if (pendingUpdate.status === "awaiting_approval" && pendingUpdate.expiresAt <= now) {
        await db.update(onchainProfileUpdates).set({ status: "failed" }).where(eq(onchainProfileUpdates.id, pendingUpdate.id));
      } else if (pendingUpdate.status === "submission_uncertain" || pendingUpdate.status === "pending") {
        const updateTx = await provider.transaction(pendingUpdate.txHash);
        if (updateTx) {
          const updateBlock = await provider.canonicalBlock(updateTx.blockHeight);
          const updateCanonical = Boolean(
            updateTx.validContract &&
            updateBlock &&
            updateBlock.hash === updateTx.blockHash &&
            updateBlock.height === updateTx.blockHeight &&
            updateBlock.slot === updateTx.slot &&
            tip.height >= updateTx.blockHeight,
          );
          const updateConfs = updateCanonical ? tip.height - updateTx.blockHeight + 1 : 0;
          const liveReachedVersion =
            outcome.liveMetadataVersion !== null && outcome.liveMetadataVersion >= pendingUpdate.targetVersion;
          if (updateCanonical && updateConfs >= confirmationDepth && liveReachedVersion) {
            await db
              .update(onchainProfileUpdates)
              .set({ status: "confirmed", confirmations: updateConfs, confirmedAt: now })
              .where(eq(onchainProfileUpdates.id, pendingUpdate.id));
          } else if (updateCanonical) {
            await db
              .update(onchainProfileUpdates)
              .set({ status: "pending", confirmations: updateConfs })
              .where(eq(onchainProfileUpdates.id, pendingUpdate.id));
          }
        } else if (tip.slot > pendingUpdate.expiresSlot + 120) {
          await db
            .update(onchainProfileUpdates)
            .set({ status: "failed" })
            .where(eq(onchainProfileUpdates.id, pendingUpdate.id));
        }
      }
    }

    let nextStatus: OnchainProfileStatus = row.status;
    let nextOwnership = outcome.ownershipState;
    if (!mintTx) {
      if ((row.status === "submission_uncertain" || row.status === "pending") && tip.slot > row.expiresSlot + 120) {
        nextStatus = "failed";
        nextOwnership = "unverified";
      } else if (row.status === "confirmed") {
        // Previously confirmed tx disappeared (reorg)
        nextStatus = "ownership_unverified";
        nextOwnership = "unverified";
      }
    } else if (outcome.mintVerified) {
      if (outcome.canonicalConfirmed) {
        nextStatus = outcome.ownershipState === "verified" ? "confirmed" : "ownership_unverified";
      } else {
        nextStatus = "pending";
        nextOwnership = "pending";
      }
    } else {
      nextStatus = "ownership_unverified";
      nextOwnership = "unverified";
    }

    const [updated] = await db
      .update(onchainProfiles)
      .set({
        status: nextStatus,
        ownershipState: nextOwnership,
        confirmations: outcome.confirmations,
        blockHash: outcome.blockHash ?? row.blockHash,
        blockHeight: outcome.blockHeight ?? row.blockHeight,
        metadataVersion: outcome.liveMetadataVersion ?? row.metadataVersion,
        onchainMetadata: outcome.liveMetadata ?? row.onchainMetadata,
        referenceTxHash: outcome.liveRefTxHash ?? row.referenceTxHash,
        referenceOutputIndex: outcome.liveRefOutputIndex ?? row.referenceOutputIndex,
        verifiedAt: outcome.badgeVerified ? now : row.verifiedAt,
        ownershipCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(onchainProfiles.id, row.id))
      .returning();

    return updated ?? row;
  }

  async function reconcileOwn(userId: string) {
    const profile = await requireProfile(userId);
    await expireAbandonedDrafts(profile.id);
    const active = await findActiveRegistration(profile.id);
    if (!active) return { registration: null };
    const updated = await reconcileRegistration(active);
    if (updated.status === "failed") {
      return { registration: null, failedTransactionHash: updated.mintTransactionHash };
    }
    const pendingUpdate = await findActiveUpdate(updated.id);
    return { registration: presentOwn(updated, profile, origin, confirmationDepth, pendingUpdate) };
  }

  async function publicIdentity(handleInput: string, opts: { forceFresh?: boolean } = {}): Promise<PublicOnchainIdentity | null> {
    const parsed = handleFormat.safeParse(normalizeHandle(handleInput));
    if (!parsed.success) return null;
    const [profile] = await db.select().from(profiles).where(eq(profiles.handle, parsed.data));
    if (!profile) return null;
    const active = await findActiveRegistration(profile.id);
    if (!active || !PUBLIC_VISIBLE_STATUSES.includes(active.status)) return null;

    const now = new Date();
    const needsRefresh =
      Boolean(opts.forceFresh) ||
      active.status === "submission_uncertain" ||
      active.status === "pending" ||
      isOwnershipStale(active, now);

    if (!needsRefresh) {
      return presentPublic(active, confirmationDepth, now, false);
    }

    if (!chain || !blueprint) {
      return presentPublic(active, confirmationDepth, now, true);
    }

    try {
      const fresh = await reconcileRegistration(active);
      if (fresh.status === "failed") return null;
      return presentPublic(fresh, confirmationDepth, new Date(), false);
    } catch {
      return presentPublic(active, confirmationDepth, now, true);
    }
  }

  async function prepareUpdate(identity: OnchainIdentityActor, input: z.infer<typeof onchainUpdatePrepareInput>) {
    const { chain: provider, blueprint: loaded } = requireChain();
    const profile = await requireProfile(identity.userId);
    const active = await findActiveRegistration(profile.id);
    if (!active || (active.status !== "confirmed" && active.status !== "ownership_unverified")) {
      throw new SocialFailure(409, "ONCHAIN_PROFILE_REQUIRED", "Mint and confirm your CIP-68 on-chain profile before updating on-chain metadata.");
    }
    const { binding, ownerAddr } = await verifyChallengeProofs(
      identity, profile.id, "update", input.challengeId, { identity: input.identity, payment: input.payment },
    );
    if (ownerAddr.credentialHash !== active.ownerPaymentCredential) {
      throw new SocialFailure(403, "OWNER_CREDENTIAL_MISMATCH", "Only the original verified payment key can update on-chain profile metadata.");
    }

    const [refUtxos, walletUtxos, protocol, tip] = await Promise.all([
      provider.assetUtxos(active.metadataScriptAddress, active.referenceAssetUnit),
      provider.addressUtxos(ownerAddr.address),
      provider.scriptParams(),
      provider.tip(),
    ]);
    if (refUtxos.length !== 1 || !refUtxos[0].inlineDatum) {
      throw new SocialFailure(409, "REFERENCE_UTXO_UNAVAILABLE", "Could not locate the unique live CIP-68 reference NFT UTxO on Preprod.");
    }
    const liveRef = refUtxos[0];
    const parsedLiveDatum = parseCip68ProfileDatumCbor(liveRef.inlineDatum!);
    if (
      !parsedLiveDatum ||
      parsedLiveDatum.extra.policyId !== active.policyId ||
      parsedLiveDatum.extra.profileId !== profile.id ||
      parsedLiveDatum.extra.ownerPaymentCredential !== active.ownerPaymentCredential
    ) {
      throw new SocialFailure(409, "REFERENCE_DATUM_INVALID", "The live on-chain reference datum does not match this profile.");
    }

    const byRef = new Map(walletUtxos.map((u) => [refKey(u), u]));
    const selectedWalletUtxos = input.inputs
      .map((ref) => byRef.get(refKey(ref)))
      .filter((u): u is NonNullable<typeof u> => Boolean(u));
    const userNftUtxo =
      selectedWalletUtxos.find((u) => u.value[active.userAssetUnit] === 1n) ??
      walletUtxos.find((u) => u.value[active.userAssetUnit] === 1n);
    if (!userNftUtxo) {
      throw new SocialFailure(
        403,
        "USER_NFT_REQUIRED",
        "Your verified payment address does not currently hold the label-222 user NFT on Preprod. Ownership is required to update on-chain metadata.",
      );
    }
    const collateralUtxo = byRef.get(refKey(input.collateral));
    if (!collateralUtxo || !isEligibleCollateral(collateralUtxo, ownerAddr.address)) {
      throw new SocialFailure(
        409,
        "COLLATERAL_REQUIRED",
        "A pure-ADA collateral UTxO of at least 2 ADA (5 ADA recommended) is required on Preprod.",
      );
    }

    const nextVersion = parsedLiveDatum.extra.metadataVersion + 1;
    const nextMetadata = buildPublicProfileMetadata({
      profileId: profile.id,
      handle: profile.handle,
      displayName: profile.displayName,
      bio: profile.bio,
      origin,
      metadataVersion: nextVersion,
      avatarCid: input.avatarCid ?? parsedLiveDatum.metadata.avatarCid,
    });
    const expiresAt = new Date(Date.now() + 600_000);
    const expiresSlot = tip.slot + 600;

    const built = await buildProfileUpdateTx({
      blueprint: loaded,
      policyId: active.policyId,
      profileId: profile.id,
      ownerAddress: ownerAddr.address,
      referenceUtxo: liveRef,
      userNftUtxo,
      fundingUtxos: selectedWalletUtxos,
      collateralUtxo,
      nextMetadata,
      protocol,
      expiresSlot,
    });

    const createdUpdate = await db.transaction(async (tx) => {
      const [session] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(
          eq(sessions.id, identity.sessionId),
          eq(sessions.userId, identity.userId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, sql`clock_timestamp()`),
        ))
        .for("share");
      if (!session) throw new SocialFailure(401, "SESSION_ENDED", "Sign in again to update on-chain metadata.");

      await tx.select({ id: onchainProfiles.id }).from(onchainProfiles).where(eq(onchainProfiles.id, active.id)).for("update");
      const now = new Date();
      await tx
        .update(onchainProfileUpdates)
        .set({ status: "failed" })
        .where(and(
          eq(onchainProfileUpdates.onchainProfileId, active.id),
          eq(onchainProfileUpdates.status, "awaiting_approval"),
          lte(onchainProfileUpdates.expiresAt, now),
        ));

      const [consumed] = await tx
        .update(onchainProfileChallenges)
        .set({ consumedAt: sql`clock_timestamp()` })
        .where(binding)
        .returning({ id: onchainProfileChallenges.id });
      if (!consumed) throw new SocialFailure(409, "CHALLENGE_USED", "This update challenge expired or was already used.");

      const [existing] = await tx
        .select({ id: onchainProfileUpdates.id })
        .from(onchainProfileUpdates)
        .where(and(
          eq(onchainProfileUpdates.onchainProfileId, active.id),
          notInArray(onchainProfileUpdates.status, ["confirmed", "failed"]),
        ))
        .limit(1);
      if (existing) {
        throw new SocialFailure(409, "UPDATE_IN_PROGRESS", "Another metadata update is already active for this profile.");
      }

      const [row] = await tx
        .insert(onchainProfileUpdates)
        .values({
          onchainProfileId: active.id,
          targetVersion: nextVersion,
          ownerAddress: ownerAddr.address,
          txHash: built.txHash,
          unsignedTx: built.unsigned,
          fee: built.fee,
          lockedLovelace: built.lockedLovelace,
          expiresSlot: built.expiresSlot,
          expiresAt,
          metadataSnapshot: nextMetadata,
          status: "awaiting_approval",
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw new SocialFailure(409, "UPDATE_IN_PROGRESS", "Could not reserve metadata update transaction.");
      return row;
    });

    return {
      registration: presentOwn(active, profile, origin, confirmationDepth, createdUpdate),
      update: presentUpdate(createdUpdate, confirmationDepth),
      unsigned: built.unsigned,
    };
  }

  async function reserveUpdate(userId: string, updateId: string, witnessHex: string) {
    const { chain: provider } = requireChain();
    const profile = await requireProfile(userId);
    const active = await findActiveRegistration(profile.id);
    if (!active) throw new SocialFailure(404, "ONCHAIN_PROFILE_NOT_FOUND", "No on-chain profile found.");
    const [candidate] = await db
      .select()
      .from(onchainProfileUpdates)
      .where(and(eq(onchainProfileUpdates.id, updateId), eq(onchainProfileUpdates.onchainProfileId, active.id)));
    if (!candidate || candidate.status !== "awaiting_approval") {
      throw new SocialFailure(409, "UPDATE_STATE", "This metadata update can no longer be submitted.");
    }
    if (candidate.expiresAt <= new Date()) {
      await expireAbandonedUpdates(active.id);
      throw new SocialFailure(409, "UPDATE_EXPIRED", "This metadata update expired. Prepare a new update.");
    }

    let signed: string;
    try {
      signed = verifyAndAttachPlutusWitness(
        candidate.unsignedTx,
        witnessHex,
        candidate.txHash,
        active.ownerPaymentCredential,
      );
    } catch {
      throw new SocialFailure(403, "INVALID_WITNESS", "The wallet witness does not validly sign the metadata update transaction.");
    }
    const tip = await provider.tip();
    if (tip.slot + 5 >= candidate.expiresSlot) {
      throw new SocialFailure(409, "UPDATE_EXPIRED", "The update validity window expired. Prepare a new update.");
    }

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(onchainProfileUpdates)
        .where(and(eq(onchainProfileUpdates.id, candidate.id), eq(onchainProfileUpdates.onchainProfileId, active.id)))
        .for("update");
      if (!row || row.status !== "awaiting_approval") {
        throw new SocialFailure(409, "UPDATE_STATE", "This update was already reserved or cancelled.");
      }
      const [marked] = await tx
        .update(onchainProfileUpdates)
        .set({ status: "submission_uncertain", submittedAt: sql`clock_timestamp()` })
        .where(eq(onchainProfileUpdates.id, row.id))
        .returning();
      return marked;
    });

    return {
      registration: presentOwn(active, profile, origin, confirmationDepth, updated),
      update: presentUpdate(updated, confirmationDepth),
      signed,
    };
  }

  async function markUpdateSubmitted(userId: string, updateId: string, hash: string) {
    const profile = await requireProfile(userId);
    const active = await findActiveRegistration(profile.id);
    if (!active) throw new SocialFailure(404, "ONCHAIN_PROFILE_NOT_FOUND", "No on-chain profile found.");
    const [row] = await db
      .select()
      .from(onchainProfileUpdates)
      .where(and(eq(onchainProfileUpdates.id, updateId), eq(onchainProfileUpdates.onchainProfileId, active.id)));
    if (!row) throw new SocialFailure(404, "UPDATE_NOT_FOUND", "No such metadata update.");
    if (row.txHash !== hash) {
      throw new SocialFailure(409, "HASH_MISMATCH", "The wallet returned a different transaction hash.");
    }
    if (!ACTIVE_UPDATE_STATUSES.includes(row.status) && row.status !== "confirmed") {
      throw new SocialFailure(409, "UPDATE_STATE", "This update cannot be marked submitted.");
    }
    const [updated] = await db
      .update(onchainProfileUpdates)
      .set({ status: "pending" })
      .where(and(eq(onchainProfileUpdates.id, row.id), eq(onchainProfileUpdates.status, "submission_uncertain")))
      .returning();
    const finalRow = updated ?? row;
    return {
      registration: presentOwn(active, profile, origin, confirmationDepth, finalRow),
      update: presentUpdate(finalRow, confirmationDepth),
    };
  }

  async function cancelUpdate(userId: string, updateId: string) {
    const profile = await requireProfile(userId);
    const active = await findActiveRegistration(profile.id);
    if (!active) throw new SocialFailure(404, "ONCHAIN_PROFILE_NOT_FOUND", "No on-chain profile found.");
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(onchainProfileUpdates)
        .where(and(eq(onchainProfileUpdates.id, updateId), eq(onchainProfileUpdates.onchainProfileId, active.id)))
        .for("update");
      if (!row) throw new SocialFailure(404, "UPDATE_NOT_FOUND", "No such metadata update.");
      if (row.status !== "awaiting_approval") {
        throw new SocialFailure(409, "UPDATE_STATE", "A reserved or submitted update cannot be cancelled; reconcile its transaction hash.");
      }
      await tx.update(onchainProfileUpdates).set({ status: "failed" }).where(eq(onchainProfileUpdates.id, row.id));
    });
    return { cancelled: true };
  }

  return {
    ownRegistration,
    issueChallenge,
    prepareMint,
    mintApproval,
    reserveMint,
    markMintSubmitted,
    cancelMint,
    reconcileOwn,
    publicIdentity,
    prepareUpdate,
    reserveUpdate,
    markUpdateSubmitted,
    cancelUpdate,
  };
}
