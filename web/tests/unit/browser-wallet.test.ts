import { beforeEach, describe, expect, it, vi } from "vitest";
import { encode } from "cborg";
import { hex } from "@scure/base";
import {
  discoverWallets, encodedWalletProof, formatAda, openWallet, readWallet, readWalletBalance,
  walletErrorCode, walletFingerprint, type Cip30Wallet,
} from "@/lib/cardano/browser-wallet";
import { walletFixture } from "../fixtures/wallet";

const mesh = vi.hoisted(() => ({ getInstalledWallets: vi.fn(), enable: vi.fn() }));
vi.mock("@meshsdk/wallet", () => ({ BrowserWallet: mesh }));

const payment = walletFixture();
const stake = walletFixture("stake");
const other = walletFixture();
const mainnet = walletFixture("payment", 1);
const signData = vi.fn(async () => payment.proof("ok"));

function wallet(): Cip30Wallet {
  return {
    getNetworkId: vi.fn(async () => 0),
    getChangeAddress: vi.fn(async () => hex.encode(payment.bytes)),
    getRewardAddresses: vi.fn(async () => [hex.encode(stake.bytes)]),
    getBalance: vi.fn(async () => hex.encode(encode(1_234_567n))),
    signData,
  };
}

beforeEach(() => vi.resetAllMocks());

describe("CIP-30 adapter", () => {
  it("discovers actual compatible choices without requiring a fixed provider", async () => {
    mesh.getInstalledWallets.mockReturnValue([]);
    expect(await discoverWallets()).toEqual([]);
    mesh.getInstalledWallets.mockReturnValue([
      { id: "lace", name: " Lace " }, { id: "bad id", name: "Ignore" }, { id: "vespr", name: "Vespr" },
    ]);
    expect(await discoverWallets()).toEqual([{ id: "lace", name: "Lace" }, { id: "vespr", name: "Vespr" }]);
  });

  it("connects the selected provider and handles declines and missing APIs", async () => {
    mesh.getInstalledWallets.mockReturnValue([{ id: "lace", name: "Lace" }]);
    const adapter = wallet();
    mesh.enable.mockResolvedValue({ walletInstance: adapter });
    expect(await openWallet("lace")).toBe(adapter);
    mesh.enable.mockRejectedValue({ code: -3 });
    await expect(openWallet("lace")).rejects.toMatchObject({ code: -3 });
    expect(walletErrorCode({ code: -3 })).toBe(-3);
    mesh.enable.mockResolvedValue({ walletInstance: {} });
    await expect(openWallet("lace")).rejects.toThrow("CIP-30");
    await expect(openWallet("missing")).rejects.toThrow("no longer available");
  });

  it("detects changed accounts, changed networks, and inconsistent address networks", async () => {
    const adapter = wallet();
    const first = await readWallet(adapter);
    expect(first.payment.address).toBe(payment.address);
    expect(first.rewards[0]?.address).toBe(stake.address);
    const changed = await readWallet({ ...adapter, getChangeAddress: async () => other.address });
    expect(walletFingerprint(changed)).not.toBe(walletFingerprint(first));
    await expect(readWallet({ ...adapter, getNetworkId: async () => 1 })).rejects.toThrow();
    const reportedMainnet = await readWallet({ ...adapter, getNetworkId: async () => 1, getChangeAddress: async () => mainnet.address });
    expect(reportedMainnet.networkId).toBe(1);
    expect(reportedMainnet.rewards).toEqual([]);
  });

  it("passes the address and exact UTF-8 hex to the raw signing API", async () => {
    const adapter = wallet();
    const { payment: address } = await readWallet(adapter);
    signData.mockResolvedValue(payment.proof("Signed · Kalki"));
    await encodedWalletProof(adapter, address, "Signed · Kalki");
    expect(signData).toHaveBeenCalledWith(hex.encode(payment.bytes), hex.encode(new TextEncoder().encode("Signed · Kalki")));
  });

  it("keeps lovelace and native quantities exact and rejects unreadable balances", async () => {
    const policy = new Uint8Array(28).fill(17);
    const asset = new Uint8Array([0x54, 0x4b]);
    const amount = 9_007_199_254_740_999n;
    const encoded = hex.encode(encode([1_234_567n, new Map([[policy, new Map([[asset, amount]])]])]));
    const adapter = { ...wallet(), getBalance: async () => encoded };
    const balance = await readWalletBalance(adapter);
    expect(balance.assets).toEqual([{ unit: hex.encode(policy) + ".544b", quantity: amount }]);
    expect(formatAda(balance.lovelace)).toBe("1.234567");
    expect(formatAda(9_007_199_254_740_999n)).toBe("9,007,199,254.740999");
    await expect(readWalletBalance({ ...adapter, getBalance: async () => "not-cbor" })).rejects.toThrow();
    await expect(readWalletBalance({ ...adapter, getBalance: async () => { throw new Error("Unavailable"); } })).rejects.toThrow("Unavailable");
  });
});
