// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_V3_COST_MODEL_LIST } from "@meshsdk/common";
import { toPlutusData } from "@meshsdk/core-cst";
import { hex } from "@scure/base";
import { encode } from "cborg";
import {
  deriveProfileScripts,
  loadProfileBlueprint,
  resetBlueprintCache,
} from "@/lib/onchain-identity/blueprint";
import {
  buildPublicProfileMetadata,
  CIP68_LABEL_100,
  CIP68_LABEL_222,
  onchainChallengeInput,
  onchainMintPrepareInput,
  profileAssetSuffix,
  profileAssetUnits,
  publicOnchainMetadataSchema,
} from "@/lib/onchain-identity/contracts";
import { buildCip68ProfileDatum, parseCip68ProfileDatumCbor } from "@/lib/onchain-identity/datum";
import { blockfrostOnchain, onchainConfig, type ScriptChainTx, type ScriptProtocolBundle, type ScriptUtxo } from "@/lib/onchain-identity/provider";
import { selectMintInputs, selectUpdateInputs, signAndSubmitMint } from "@/lib/onchain-identity/browser";
import {
  buildProfileMintTx,
  buildProfileUpdateTx,
  verifyAndAttachPlutusWitness,
  verifyOnchainMintEvidence,
} from "@/lib/onchain-identity/tx";
import { eventEnvelope, socialScopes } from "@/lib/social-signing/contracts";
import type { Cip30Wallet } from "@/lib/cardano/browser-wallet";
import { walletFixture } from "../fixtures/wallet";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetBlueprintCache();
});

const PROFILE_ID = "550e8400-e29b-41d4-a716-446655440000";
const SEED_TX_HASH = "11".repeat(32);
const COLL_TX_HASH = "22".repeat(32);
const FEE_TX_HASH = "33".repeat(32);
const SLOT = 110_000_000;

const preprodScriptParams: ScriptProtocolBundle = {
  params: {
    epoch: 240,
    minFeeA: 44,
    minFeeB: 155381,
    maxTxSize: 16384,
    maxValSize: 5000,
    coinsPerUtxoSize: 4310,
    maxBlockSize: 90112,
    maxBlockHeaderSize: 1100,
    keyDeposit: 2000000,
    poolDeposit: 500000000,
    decentralisation: 0,
    minPoolCost: "170000000",
    priceMem: 0.0577,
    priceStep: 0.0000721,
    maxTxExMem: "14000000",
    maxTxExSteps: "10000000000",
    maxBlockExMem: "62000000",
    maxBlockExSteps: "20000000000",
    collateralPercent: 150,
    maxCollateralInputs: 3,
    minFeeRefScriptCostPerByte: 15,
  },
  costModels: [[], [], DEFAULT_V3_COST_MODEL_LIST],
};

function makePlainUtxo(txHash: string, index: number, address: string, lovelace: bigint, extra: Record<string, bigint> = {}): ScriptUtxo {
  return {
    txHash,
    index,
    address,
    value: { lovelace, ...extra },
    inlineDatum: null,
    dataHash: null,
    referenceScriptHash: null,
    collateral: false,
    reference: false,
  };
}

function encodeWalletCoin(utxo: ScriptUtxo, addrBytes: Uint8Array) {
  const nonAda = Object.entries(utxo.value).filter(([unit]) => unit !== "lovelace");
  let value: unknown = utxo.value.lovelace;
  if (nonAda.length) {
    const map = new Map<Uint8Array, Map<Uint8Array, bigint>>();
    for (const [unit, qty] of nonAda) {
      const policy = hex.decode(unit.slice(0, 56));
      const name = hex.decode(unit.slice(56));
      let inner = [...map.entries()].find(([k]) => Buffer.from(k).equals(policy))?.[1];
      if (!inner) {
        inner = new Map();
        map.set(policy, inner);
      }
      inner.set(name, qty);
    }
    value = [utxo.value.lovelace, map];
  }
  return hex.encode(encode([[hex.decode(utxo.txHash), utxo.index], [addrBytes, value]]));
}

describe("CIP-68 on-chain profile identity contracts, transactions, and verification", () => {
  it("derives length-safe CIP-67/CIP-68 asset names, rejects private metadata, and blocks social keys from blockchain actions", () => {
    const suffix = profileAssetSuffix(PROFILE_ID);
    expect(suffix).toHaveLength(56); // 28 bytes
    const policy = "aa".repeat(28);
    const units = profileAssetUnits(policy, PROFILE_ID);
    expect(units.referenceAssetName).toBe(CIP68_LABEL_100 + suffix);
    expect(units.userAssetName).toBe(CIP68_LABEL_222 + suffix);
    expect(units.referenceAssetName.length / 2).toBe(32); // Cardano max 32 bytes
    expect(units.userAssetName.length / 2).toBe(32);

    // Reject private metadata fields (email, ip, sessionId, etc.)
    expect(publicOnchainMetadataSchema.safeParse({
      name: "Alice",
      profileId: PROFILE_ID,
      username: "alice",
      url: "https://kalki.example/u/alice",
      metadataVersion: 1,
      email: "alice@example.com",
    }).success).toBe(false);

    // Reject arbitrary policyId / client ownership fields in API payloads
    expect(onchainChallengeInput.safeParse({ action: "mint", ownerAddress: walletFixture("stake").address }).success).toBe(false);
    expect(onchainChallengeInput.safeParse({ action: "mint", ownerAddress: walletFixture("payment", 1).address }).success).toBe(false);
    expect(onchainMintPrepareInput.safeParse({ policyId: policy, verified: true }).success).toBe(false);

    // Existing delegated Ed25519 social keys have zero blockchain mint/update scopes
    expect(socialScopes.some((scope) => /mint|nft|cip68|onchain|blockchain|metadata\.update/i.test(scope))).toBe(false);
    expect(eventEnvelope.safeParse({ type: "onchain.mint" }).success).toBe(false);
    expect(eventEnvelope.safeParse({ type: "profile.mint" }).success).toBe(false);
  });

  it("loads the compiled CIP-57 blueprint and degrades gracefully when plutus.json is absent", () => {
    expect(loadProfileBlueprint("E:/nonexistent/plutus.json")).toBeNull();
    const bp = loadProfileBlueprint();
    expect(bp).not.toBeNull();
    expect(bp!.metadataScriptHash).toMatch(/^[a-f0-9]{56}$/);
    expect(bp!.metadataScriptAddress).toMatch(/^addr_test1/);
  });

  it("encodes and strictly decodes CIP-68 inline datums and rejects tampered or private datums", () => {
    const owner = walletFixture();
    const policyId = "ab".repeat(28);
    const meta = buildPublicProfileMetadata({
      profileId: PROFILE_ID,
      handle: "alice",
      displayName: "Alice",
      bio: "Longer than 64 bytes Cardano Preprod builder bio to exercise indefinite byte-string chunking in Plutus Data CBOR!",
      origin: "https://kalki.example",
      metadataVersion: 1,
      avatarCid: "bafkreicvhjv5mipe2mk4uiq77tg5ykl7qevnj43ubonhtfj5jcseflxvsm",
    });
    const datumData = buildCip68ProfileDatum({
      policyId,
      ownerPaymentCredential: owner.hash,
      metadata: meta,
    });
    const datumCbor = toPlutusData(datumData).toCbor();
    const parsed = parseCip68ProfileDatumCbor(datumCbor);
    expect(parsed).toEqual({
      version: 1,
      extra: {
        policyId,
        profileId: PROFILE_ID,
        ownerPaymentCredential: owner.hash,
        metadataVersion: 1,
      },
      metadata: meta,
    });

    // Wrong CIP-68 version (2 instead of 1)
    const badVersion = toPlutusData({
      alternative: 0,
      fields: [datumData.fields[0], 2, datumData.fields[2]],
    }).toCbor();
    expect(parseCip68ProfileDatumCbor(badVersion)).toBeNull();

    // Private key injected into CIP-68 metadata map
    const mapWithPrivate = new Map(datumData.fields[0] as Map<string, string | number>);
    mapWithPrivate.set(Buffer.from("email").toString("hex"), Buffer.from("secret@example.com").toString("hex"));
    const badPrivate = toPlutusData({
      alternative: 0,
      fields: [mapWithPrivate, 1, datumData.fields[2]],
    }).toCbor();
    expect(parseCip68ProfileDatumCbor(badPrivate)).toBeNull();

    // Malformed CBOR
    expect(parseCip68ProfileDatumCbor("deadbeef")).toBeNull();
  });

  it("builds and UPLC-evaluates real CIP-68 mint and metadata update txs, validates witnesses, and enforces collateral", async () => {
    const bp = loadProfileBlueprint()!;
    const owner = walletFixture();
    const attacker = walletFixture();

    const seedUtxo = makePlainUtxo(SEED_TX_HASH, 0, owner.address, 20_000_000n);
    const collUtxo = makePlainUtxo(COLL_TX_HASH, 0, owner.address, 5_000_000n);
    const nonAdaUtxo = makePlainUtxo("44".repeat(32), 0, owner.address, 5_000_000n, { ["cd".repeat(28) + "01"]: 1n });
    const meta1 = buildPublicProfileMetadata({
      profileId: PROFILE_ID,
      handle: "alice",
      displayName: "Alice",
      bio: "Original bio",
      origin: "https://kalki.example",
      metadataVersion: 1,
    });

    // Rejects token-bearing UTxO as collateral (no auto-creation of collateral)
    await expect(buildProfileMintTx({
      blueprint: bp,
      profileId: PROFILE_ID,
      ownerAddress: owner.address,
      seed: seedUtxo,
      fundingUtxos: [seedUtxo],
      collateralUtxo: nonAdaUtxo,
      metadata: meta1,
      protocol: preprodScriptParams,
      expiresSlot: SLOT,
    })).rejects.toMatchObject({ code: "COLLATERAL_REQUIRED" });

    // Real Plutus V3 mint transaction + Scalus UPLC evaluation against real compiled profile_policy.ak
    const mintBuilt = await buildProfileMintTx({
      blueprint: bp,
      profileId: PROFILE_ID,
      ownerAddress: owner.address,
      seed: seedUtxo,
      fundingUtxos: [seedUtxo],
      collateralUtxo: collUtxo,
      metadata: meta1,
      protocol: preprodScriptParams,
      expiresSlot: SLOT,
    });
    expect(BigInt(mintBuilt.fee)).toBeGreaterThan(0n);
    expect(BigInt(mintBuilt.lockedLovelace)).toBeGreaterThan(0n);
    expect(mintBuilt.scripts.policyId).toMatch(/^[a-f0-9]{56}$/);

    // Verify owner witness attaches cleanly; attacker witness & wrong hash fail
    const signedMint = verifyAndAttachPlutusWitness(
      mintBuilt.unsigned,
      owner.witness(mintBuilt.txHash),
      mintBuilt.txHash,
      owner.hash,
    );
    expect(signedMint.length).toBeGreaterThan(mintBuilt.unsigned.length);
    expect(() =>
      verifyAndAttachPlutusWitness(mintBuilt.unsigned, attacker.witness(mintBuilt.txHash), mintBuilt.txHash, owner.hash),
    ).toThrow(/owner payment key/i);
    expect(() =>
      verifyAndAttachPlutusWitness(mintBuilt.unsigned, owner.witness("ff".repeat(32)), mintBuilt.txHash, owner.hash),
    ).toThrow(/signature/i);

    // Build real Plutus V3 metadata update tx + Scalus UPLC evaluation against real compiled profile_metadata.ak
    const datum1Cbor = toPlutusData(buildCip68ProfileDatum({
      policyId: mintBuilt.scripts.policyId,
      ownerPaymentCredential: owner.hash,
      metadata: meta1,
    })).toCbor();
    const refUtxo: ScriptUtxo = {
      txHash: mintBuilt.txHash,
      index: 0,
      address: bp.metadataScriptAddress,
      value: { lovelace: BigInt(mintBuilt.lockedLovelace), [mintBuilt.scripts.referenceAssetUnit]: 1n },
      inlineDatum: datum1Cbor,
      dataHash: null,
      referenceScriptHash: null,
      collateral: false,
      reference: false,
    };
    const userNftUtxo = makePlainUtxo(mintBuilt.txHash, 1, owner.address, BigInt(mintBuilt.userOutputLovelace), {
      [mintBuilt.scripts.userAssetUnit]: 1n,
    });
    const feeUtxo = makePlainUtxo(FEE_TX_HASH, 0, owner.address, 10_000_000n);
    const meta2 = buildPublicProfileMetadata({
      profileId: PROFILE_ID,
      handle: "alice",
      displayName: "Alice v2",
      bio: "Updated bio on Preprod",
      origin: "https://kalki.example",
      metadataVersion: 2,
    });

    // Rejects update if user NFT is held by attacker instead of owner
    const transferredUserUtxo = makePlainUtxo(mintBuilt.txHash, 1, attacker.address, BigInt(mintBuilt.userOutputLovelace), {
      [mintBuilt.scripts.userAssetUnit]: 1n,
    });
    await expect(buildProfileUpdateTx({
      blueprint: bp,
      policyId: mintBuilt.scripts.policyId,
      profileId: PROFILE_ID,
      ownerAddress: owner.address,
      referenceUtxo: refUtxo,
      userNftUtxo: transferredUserUtxo,
      fundingUtxos: [feeUtxo],
      collateralUtxo: collUtxo,
      nextMetadata: meta2,
      protocol: preprodScriptParams,
      expiresSlot: SLOT + 600,
    })).rejects.toMatchObject({ code: "USER_NFT_REQUIRED" });

    // Valid metadata update passes real UPLC evaluation
    const updateBuilt = await buildProfileUpdateTx({
      blueprint: bp,
      policyId: mintBuilt.scripts.policyId,
      profileId: PROFILE_ID,
      ownerAddress: owner.address,
      referenceUtxo: refUtxo,
      userNftUtxo,
      fundingUtxos: [feeUtxo],
      collateralUtxo: collUtxo,
      nextMetadata: meta2,
      protocol: preprodScriptParams,
      expiresSlot: SLOT + 600,
    });
    expect(updateBuilt.targetVersion).toBe(2);
    expect(BigInt(updateBuilt.lockedLovelace)).toBeGreaterThanOrEqual(BigInt(mintBuilt.lockedLovelace));
    expect(
      verifyAndAttachPlutusWitness(updateBuilt.unsigned, owner.witness(updateBuilt.txHash), updateBuilt.txHash, owner.hash),
    ).toBeTruthy();
  });

  it("independently verifies mint evidence and rejects wrong policy ID, bad datum, wrong owner, and transferred NFTs", () => {
    const bp = loadProfileBlueprint()!;
    const owner = walletFixture();
    const buyer = walletFixture();
    const scripts = deriveProfileScripts(bp, {
      seedTxHash: SEED_TX_HASH,
      seedOutputIndex: 0,
      profileId: PROFILE_ID,
      ownerPaymentCredential: owner.hash,
    });
    const meta1 = buildPublicProfileMetadata({
      profileId: PROFILE_ID,
      handle: "alice",
      displayName: "Alice",
      bio: "Verified builder",
      origin: "https://kalki.example",
      metadataVersion: 1,
    });
    const datum1Cbor = toPlutusData(buildCip68ProfileDatum({
      policyId: scripts.policyId,
      ownerPaymentCredential: owner.hash,
      metadata: meta1,
    })).toCbor();
    const mintTxHash = "99".repeat(32);
    const blockHash = "77".repeat(32);
    const record = {
      profileId: PROFILE_ID,
      policyId: scripts.policyId,
      referenceAssetUnit: scripts.referenceAssetUnit,
      userAssetUnit: scripts.userAssetUnit,
      metadataScriptHash: bp.metadataScriptHash,
      metadataScriptAddress: bp.metadataScriptAddress,
      seedTransactionHash: SEED_TX_HASH,
      seedOutputIndex: 0,
      ownerPaymentCredential: owner.hash,
      mintTransactionHash: mintTxHash,
    };
    const refOut: ScriptUtxo = {
      txHash: mintTxHash,
      index: 0,
      address: bp.metadataScriptAddress,
      value: { lovelace: 2_500_000n, [scripts.referenceAssetUnit]: 1n },
      inlineDatum: datum1Cbor,
      dataHash: null,
      referenceScriptHash: null,
      collateral: false,
      reference: false,
    };
    const userOut = makePlainUtxo(mintTxHash, 1, owner.address, 1_500_000n, { [scripts.userAssetUnit]: 1n });
    const mintTx: ScriptChainTx = {
      hash: mintTxHash,
      validContract: true,
      blockHash,
      blockHeight: 100,
      slot: SLOT - 10,
      fee: "350000",
      inputs: [makePlainUtxo(SEED_TX_HASH, 0, owner.address, 20_000_000n)],
      outputs: [refOut, userOut],
    };
    const canonicalBlock = { hash: blockHash, height: 100, slot: SLOT - 10 };
    const tip = { hash: "88".repeat(32), height: 102, slot: SLOT };
    const base = {
      blueprint: bp,
      record,
      mintTx,
      canonicalBlock,
      tip,
      confirmationDepth: 3,
      refHolders: [{ address: bp.metadataScriptAddress, quantity: 1n }],
      refUtxos: [refOut],
      userHolders: [{ address: owner.address, quantity: 1n }],
    };

    // 1. Valid verified mint + current ownership
    const valid = verifyOnchainMintEvidence(base);
    expect(valid.mintVerified).toBe(true);
    expect(valid.canonicalConfirmed).toBe(true);
    expect(valid.confirmations).toBe(3);
    expect(valid.ownershipState).toBe("verified");
    expect(valid.badgeVerified).toBe(true);

    // 2. Pending below confirmation threshold does not grant badge
    const pending = verifyOnchainMintEvidence({ ...base, tip: { ...tip, height: 101 } });
    expect(pending.mintVerified).toBe(true);
    expect(pending.canonicalConfirmed).toBe(false);
    expect(pending.badgeVerified).toBe(false);

    // 3. Incorrect / client-forged policy ID rejected
    expect(verifyOnchainMintEvidence({ ...base, record: { ...record, policyId: "ff".repeat(28) } }))
      .toMatchObject({ mintVerified: false, badgeVerified: false, reason: "POLICY_DERIVATION_MISMATCH" });

    // 4. Incorrect mint transaction (invalid contract, missing seed UTxO, extra minted token, wrong block)
    expect(verifyOnchainMintEvidence({ ...base, mintTx: { ...mintTx, validContract: false } }))
      .toMatchObject({ mintVerified: false, reason: "MINT_TX_INVALID" });
    expect(verifyOnchainMintEvidence({ ...base, mintTx: { ...mintTx, inputs: [makePlainUtxo("55".repeat(32), 0, owner.address, 20_000_000n)] } }))
      .toMatchObject({ mintVerified: false, reason: "SEED_UTXO_NOT_CONSUMED" });
    expect(verifyOnchainMintEvidence({ ...base, canonicalBlock: { ...canonicalBlock, hash: "ee".repeat(32) } }))
      .toMatchObject({ mintVerified: false, reason: "BLOCK_NOT_CANONICAL" });
    expect(verifyOnchainMintEvidence({
      ...base,
      mintTx: {
        ...mintTx,
        outputs: [refOut, { ...userOut, value: { lovelace: 1_500_000n, [scripts.userAssetUnit]: 2n } }],
      },
    })).toMatchObject({ mintVerified: false, reason: "MINT_QUANTITIES_INVALID" });

    // 5. Invalid initial CIP-68 datum rejected
    expect(verifyOnchainMintEvidence({
      ...base,
      mintTx: { ...mintTx, outputs: [{ ...refOut, inlineDatum: "deadbeef" }, userOut] },
    })).toMatchObject({ mintVerified: false, reason: "INITIAL_DATUM_INVALID" });

    // 6. Incorrect owner credential on minted user NFT rejected
    expect(verifyOnchainMintEvidence({
      ...base,
      mintTx: { ...mintTx, outputs: [refOut, { ...userOut, address: buyer.address }] },
    })).toMatchObject({ mintVerified: false, reason: "USER_MINT_OWNER_MISMATCH" });

    // 7. Ownership changes after transfer remove badge immediately!
    const transferred = verifyOnchainMintEvidence({
      ...base,
      userHolders: [{ address: buyer.address, quantity: 1n }],
    });
    expect(transferred.mintVerified).toBe(true);
    expect(transferred.ownershipState).toBe("transferred");
    expect(transferred.badgeVerified).toBe(false);
    expect(transferred.reason).toBe("USER_NFT_TRANSFERRED");

    // 8. False ownership claim when user NFT is absent
    const missingNft = verifyOnchainMintEvidence({ ...base, userHolders: [] });
    expect(missingNft.ownershipState).toBe("unverified");
    expect(missingNft.badgeVerified).toBe(false);
  });

  it("handles missing provider credentials cleanly and enforces browser collateral and user NFT selection", async () => {
    vi.stubEnv("BLOCKFROST_PROJECT_ID", "");
    expect(onchainConfig()).toBeNull();
    await expect(blockfrostOnchain("preprodFixture", async () => new Response(null, { status: 503 })).tip())
      .rejects.toMatchObject({ code: "CHAIN_UNAVAILABLE" });

    const owner = walletFixture();
    const tokenOnly = makePlainUtxo(SEED_TX_HASH, 0, owner.address, 5_000_000n, { ["cd".repeat(28) + "01"]: 1n });
    const pureColl = makePlainUtxo(COLL_TX_HASH, 0, owner.address, 5_000_000n);
    const makeApi = (utxos: ScriptUtxo[]): Cip30Wallet => ({
      getNetworkId: async () => 0,
      getChangeAddress: async () => owner.address,
      getBalance: async () => "",
      signData: async () => owner.proof("msg"),
      getUtxos: async () => utxos.map((u) => encodeWalletCoin(u, owner.bytes)),
      signTx: async () => "",
      submitTx: async () => "",
    });

    // Rejects when no pure-ADA collateral exists (never auto-creates collateral)
    await expect(selectMintInputs(makeApi([tokenOnly]), owner.address)).rejects.toThrow(/collateral/i);
    // Selects distinct seed + collateral when available
    const selected = await selectMintInputs(makeApi([tokenOnly, pureColl]), owner.address);
    expect(selected.collateral).toEqual({ txHash: COLL_TX_HASH, index: 0 });
    // Rejects metadata update when wallet lacks label-222 user NFT
    await expect(selectUpdateInputs(makeApi([pureColl]), owner.address, "aa".repeat(28) + CIP68_LABEL_222 + "00".repeat(28)))
      .rejects.toThrow(/label-222 user NFT/i);
  });

  it("enforces exclusive reservation before CIP-30 mint broadcast and does not submit on wallet decline", async () => {
    const owner = walletFixture();
    const txHash = "ab".repeat(32);
    const registration = {
      id: "550e8400-e29b-41d4-a716-446655440001",
      profileId: PROFILE_ID,
      networkScope: "preprod" as const,
      policyId: "aa".repeat(28),
      referenceAssetUnit: "aa".repeat(28) + CIP68_LABEL_100 + "11".repeat(28),
      userAssetUnit: "aa".repeat(28) + CIP68_LABEL_222 + "11".repeat(28),
      metadataScriptHash: "bb".repeat(28),
      metadataScriptAddress: "addr_test1wp0ve5uqtkyrueud7yq8wpne09g8qezpy4gxjx3dg57553gvl32kr",
      seedTransactionHash: SEED_TX_HASH,
      seedOutputIndex: 0,
      ownerAddress: owner.address,
      ownerPaymentCredential: owner.hash,
      mintTransactionHash: txHash,
      mintFee: "350000",
      lockedLovelace: "2500000",
      userOutputLovelace: "1200000",
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      metadataVersion: 1,
      onchainMetadata: buildPublicProfileMetadata({
        profileId: PROFILE_ID,
        handle: "alice",
        displayName: "Alice",
        bio: "Builder",
        origin: "https://kalki.example",
        metadataVersion: 1,
      }),
      status: "awaiting_approval" as const,
      ownershipState: "pending" as const,
      badgeVerified: false,
      stale: false,
      needsSync: false,
      confirmations: 0,
      requiredConfirmations: 3,
      blockHeight: null,
      blockHash: null,
      verifiedAt: null,
      ownershipCheckedAt: null,
      createdAt: new Date().toISOString(),
      pendingUpdate: null,
    };

    const declinedApi: Cip30Wallet = {
      getNetworkId: async () => 0,
      getChangeAddress: async () => owner.address,
      getBalance: async () => "",
      signData: async () => owner.proof("msg"),
      getUtxos: async () => [],
      signTx: vi.fn().mockRejectedValue({ code: 2 }),
      submitTx: vi.fn(),
    };
    const fetchMock = vi.fn(async () => Response.json({ registration, unsigned: "84a0a0f5f6" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(signAndSubmitMint(declinedApi, txHash, vi.fn())).rejects.toEqual({ code: 2 });
    expect(declinedApi.submitTx).not.toHaveBeenCalled();

    let canReserve = true;
    const approvedApi: Cip30Wallet = {
      ...declinedApi,
      signTx: vi.fn(async () => owner.witness(txHash)),
      submitTx: vi.fn(async () => txHash),
    };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/mint/approval")) return Response.json({ registration, unsigned: "84a0a0f5f6" });
      if (url.endsWith("/mint/reserve") && canReserve) {
        canReserve = false;
        return Response.json({ registration: { ...registration, status: "submission_uncertain" }, signed: "84a0a0f5f6" });
      }
      if (url.endsWith("/mint/submitted")) return Response.json({ registration: { ...registration, status: "pending" } });
      return Response.json({ error: { code: "MINT_STATE", message: "Already reserved" } }, { status: 409 });
    }));
    const onProgress = vi.fn();
    await expect(signAndSubmitMint(approvedApi, txHash, onProgress)).resolves.toMatchObject({
      registration: { status: "pending" },
    });
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ status: "submission_uncertain" }));
    await expect(signAndSubmitMint(approvedApi, txHash, onProgress)).rejects.toMatchObject({ code: "MINT_STATE" });
    expect(approvedApi.submitTx).toHaveBeenCalledTimes(1);
  });
});
