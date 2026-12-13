// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { assetUnit, destinationInput, intentInput, lovelace, paymentAddress, toAmount, type IntentView } from "@/lib/payments/contracts";
import { eventEnvelope, socialScopes } from "@/lib/social-signing/contracts";
import { buildPayment, matchChainPayment } from "@/lib/payments/build";
import { attachPaymentWitness, inspectPayment, readWalletCoin } from "@/lib/payments/ledger";
import { blockfrost, paymentsConfig, type ChainTransaction } from "@/lib/payments/provider";
import { selectFunding, submitReviewed } from "@/lib/payments/browser";
import { requestAccessible } from "@/lib/payments/destinations";
import { paymentAmount } from "@/lib/payments/display";
import type { Cip30Wallet } from "@/lib/cardano/browser-wallet";
import { paymentAsset, paymentFixture, preprodParameters, protocol, slot, unrelatedAsset } from "../fixtures/payment";
import { walletFixture } from "../fixtures/wallet";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function builtFixture(asset = paymentAsset, amount = "25") {
  const { sender, recipient, coin, rawCoin } = paymentFixture();
  const expected = { sender: sender.address, recipient: recipient.address, asset, amount };
  const built = await buildPayment(expected, [coin], await protocol(), slot);
  const shape = { ...expected, outputLovelace: built.outputLovelace };
  const decoded = inspectPayment(built.unsigned, shape);
  const chain: ChainTransaction = { hash: built.hash, blockHash: "70".repeat(32), blockHeight: 1, slot: slot - 1, valid: true,
    inputs: [coin], fee: built.fee, outputs: decoded.outputs.map((output, index) => ({ ...output, index, txHash: built.hash })) };
  return { sender, recipient, coin, rawCoin, built, shape, decoded, chain };
}

describe("Preprod payment boundaries", () => {
  it("uses valid payment keys and exact quantities, and excludes financial social events", () => {
    expect(paymentAddress(walletFixture("stake").address)).toBeNull();
    expect(paymentAddress(walletFixture("payment", 1).address)).toBeNull();
    expect(paymentAddress(walletFixture().address)).toBeTruthy();
    expect(toAmount(lovelace, "2.000001")).toBe("2000001");
    expect(toAmount(paymentAsset, "18446744073709551615")).toBe("18446744073709551615");
    expect(paymentAmount(paymentAsset, "9007199254740999", { name: "Test", decimals: 6 })).toBe(
      `9007199254.740999 Test · 9007199254740999 raw units · ${paymentAsset}`);
    for (const bad of ["0", "-1", "1e3", "1.0000001", "99999999999"]) expect(() => toAmount(lovelace, bad)).toThrow();
    for (const bad of ["0", "-1", "3.5", "18446744073709551616"]) expect(() => toAmount(paymentAsset, bad)).toThrow();
    expect(assetUnit.safeParse("TEST").success).toBe(false);
    expect(destinationInput.safeParse({ action: "disable", address: "extra" }).success).toBe(false);
    expect(intentInput.safeParse({ type: "transfer", confirmed: true }).success).toBe(false);
    expect(socialScopes.some((scope) => /payment|transfer|tip|trade/.test(scope))).toBe(false);
    expect(eventEnvelope.safeParse({ type: "payment.send" }).success).toBe(false);
  });

  it("constructs a real MeshJS native-token transaction, reserves minimum ADA and preserves unrelated change", async () => {
    const { built, decoded, sender, recipient, coin, rawCoin } = await builtFixture();
    expect(readWalletCoin(rawCoin)).toEqual(coin);
    expect(BigInt(built.minLovelace)).toBeGreaterThan(0n);
    expect(decoded.outputs[decoded.outputIndex]).toEqual({ address: recipient.address, value: { lovelace: BigInt(built.minLovelace), [paymentAsset]: 25n } });
    expect(decoded.outputs.find((o) => o.address === sender.address)?.value).toMatchObject({ [paymentAsset]: 175n, [unrelatedAsset]: 8n });
    expect(decoded.hash).toBe(built.hash);
    expect(BigInt(built.fee)).toBeGreaterThan(0n);
    await expect(buildPayment({ sender: sender.address, recipient: recipient.address, asset: lovelace, amount: "1" },
      [coin], await protocol(), slot)).rejects.toMatchObject({ code: "MINIMUM_ADA" });
  });

  it("validates real key witnesses and independent recipient, amount, asset, hash and sender evidence", async () => {
    const { sender, recipient, built, shape, chain, coin, decoded } = await builtFixture();
    expect(attachPaymentWitness(built.unsigned, sender.witness(built.hash), sender.address)).toContain(hexBody(decoded.bodyBytes));
    expect(() => attachPaymentWitness(built.unsigned, recipient.witness(built.hash), sender.address)).toThrow();
    expect(() => attachPaymentWitness(built.unsigned, sender.witness("ff".repeat(32)), sender.address)).toThrow();
    expect(matchChainPayment(chain, built.unsigned, shape, sender.hash)).toMatchObject({ asset: paymentAsset, address: recipient.address, amount: "25" });
    expect(matchChainPayment(chain, built.unsigned, shape, recipient.hash)).toBeNull();
    for (const change of [
      { hash: "ff".repeat(32) }, { valid: false }, { slot }, { inputs: [{ ...coin, address: recipient.address }] },
      { outputs: chain.outputs.map((o) => ({ ...o, address: sender.address })) },
      { outputs: chain.outputs.map((o) => ({ ...o, value: { lovelace: o.value.lovelace, [unrelatedAsset]: 25n } })) },
      { outputs: chain.outputs.map((o) => ({ ...o, value: { ...o.value, [paymentAsset]: 26n } })) },
    ]) expect(matchChainPayment({ ...chain, ...change }, built.unsigned, shape, sender.hash)).toBeNull();
  });

  it("checks Preprod provider configuration and treats indexing or transport failures as unconfirmed", async () => {
    vi.stubEnv("BLOCKFROST_PROJECT_ID", "previewFixture");
    expect(paymentsConfig()).toBeNull();
    vi.stubEnv("BLOCKFROST_PROJECT_ID", "preprodFixture");
    vi.stubEnv("CARDANO_NETWORK", "preprod");
    vi.stubEnv("CARDANO_PROVIDER", "blockfrost");
    vi.stubEnv("CARDANO_CONFIRMATIONS", "3");
    expect(paymentsConfig()?.depth).toBe(3);
    const fetcher = vi.fn(async () => Response.json(preprodParameters));
    await blockfrost("preprodFixture", fetcher).params();
    expect(fetcher).toHaveBeenCalledWith("https://cardano-preprod.blockfrost.io/api/v0/epochs/latest/parameters",
      expect.objectContaining({ headers: { project_id: "preprodFixture" }, redirect: "error" }));
    await expect(blockfrost("preprodFixture", async () => new Response(null, { status: 404 })).transaction("12".repeat(32))).resolves.toBeNull();
    await expect(blockfrost("preprodFixture", async () => new Response(null, { status: 504 })).tip())
      .rejects.toMatchObject({ code: "CHAIN_UNAVAILABLE" });
    const metadata = { name: "Test", decimals: 4 };
    await expect(blockfrost("preprodFixture", async () => Response.json({ asset: paymentAsset, metadata })).metadata?.(paymentAsset))
      .resolves.toEqual(metadata);
    await expect(blockfrost("preprodFixture", async () => Response.json({ asset: unrelatedAsset, metadata })).metadata?.(paymentAsset))
      .resolves.toBeNull();
  });

  it("requires fresh approval and an exclusive reservation before CIP-30 submission", async () => {
    const { sender, recipient, built, rawCoin, shape } = await builtFixture(lovelace, "2000000");
    const id = crypto.randomUUID();
    const intent: IntentView = { id, type: "transfer", status: "awaiting_approval", sender: sender.address,
      recipient: { profileId: id, handle: "recipient", displayName: "Recipient", address: recipient.address, destinationId: id, version: 1 },
      asset: shape.asset, amount: shape.amount, expiresAt: new Date().toISOString(), hash: built.hash, fee: built.fee,
      outputLovelace: built.outputLovelace, minLovelace: built.minLovelace, confirmations: 0, requiredConfirmations: 3 };
    const api: Cip30Wallet = { getNetworkId: async () => 0, getChangeAddress: async () => sender.address, getBalance: async () => "",
      signData: async () => sender.proof("funding"), getUtxos: async () => [rawCoin], signTx: vi.fn().mockRejectedValue({ code: 2 }),
      submitTx: vi.fn() };
    await expect(selectFunding({ ...api, getNetworkId: async () => 1 }, shape.asset, shape.amount)).rejects.toThrow(/Preprod/);
    const fetcher = vi.fn(async () => Response.json({ intent, unsigned: built.unsigned }));
    vi.stubGlobal("fetch", fetcher);
    await expect(submitReviewed(api, intent, vi.fn())).rejects.toEqual({ code: 2 });
    expect(api.submitTx).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const signedApi = { ...api, signTx: async () => sender.witness(built.hash), submitTx: vi.fn(async () => built.hash) };
    let reserve = true;
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      if (path.endsWith("/approval")) return Response.json({ intent, unsigned: built.unsigned });
      if (path.endsWith("/reserve") && reserve) {
        reserve = false;
        return Response.json({ intent: { ...intent, status: "submission_uncertain" } });
      }
      if (path.endsWith("/submitted")) return Response.json({ intent: { ...intent, status: "submitted" } });
      return Response.json({ error: { code: "PAYMENT_STATE", message: "Already reserved" } }, { status: 409 });
    }));
    const progress = vi.fn();
    await expect(submitReviewed(signedApi, intent, progress)).resolves.toMatchObject({ intent: { status: "submitted" } });
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ hash: built.hash, status: "submission_uncertain" }));
    await expect(submitReviewed(signedApi, intent, progress)).rejects.toMatchObject({ code: "PAYMENT_STATE" });
    expect(signedApi.submitTx).toHaveBeenCalledTimes(1);
  });

  it("rejects expired, cancelled, and fulfilled requests", () => {
    const now = new Date();
    const row = { expiresAt: new Date(+now + 1), cancelledAt: null, fulfilledAt: null } as Parameters<typeof requestAccessible>[0];
    expect(requestAccessible(row, now)).toBe(true);
    expect(requestAccessible({ ...row, expiresAt: now }, now)).toBe(false);
    expect(requestAccessible({ ...row, cancelledAt: now }, now)).toBe(false);
    expect(requestAccessible({ ...row, fulfilledAt: now }, now)).toBe(false);
  });
});

function hexBody(bytes: Uint8Array) { return Buffer.from(bytes).toString("hex"); }
