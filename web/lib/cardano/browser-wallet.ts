import { hex } from "@scure/base";
import { decode } from "cborg";
import { parseCardanoAddress, type CardanoAddress } from "./address";
import type { WalletProof } from "./signatures";

export type WalletOption = { id: string; name: string };

export type Cip30Wallet = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getRewardAddresses?(): Promise<string[]>;
  getBalance(): Promise<string>;
  signData(address: string, payload: string): Promise<WalletProof>;
  getUtxos?(): Promise<string[] | null | undefined>;
  signTx?(tx: string, partialSign?: boolean): Promise<string>;
  submitTx?(tx: string): Promise<string>;
};

export type WalletSnapshot = {
  networkId: 0 | 1;
  payment: CardanoAddress;
  rewards: CardanoAddress[];
};
export type WalletBalance = { lovelace: bigint; assets: { unit: string; quantity: bigint }[] };

export async function discoverWallets(): Promise<WalletOption[]> {
  if (typeof window === "undefined") return [];
  const { BrowserWallet } = await import("@meshsdk/wallet");
  const options = await BrowserWallet.getInstalledWallets();
  return options.filter(({ id, name }) =>
    /^[a-z0-9][a-z0-9_-]{0,39}$/i.test(id) && typeof name === "string" && name.trim().length > 0,
  ).map(({ id, name }) => ({ id, name: name.trim().slice(0, 60) }));
}

export async function openWallet(id: string): Promise<Cip30Wallet> {
  const { BrowserWallet } = await import("@meshsdk/wallet");
  if (!(await discoverWallets()).some((item) => item.id === id)) {
    throw new Error("Wallet extension is no longer available.");
  }
  const { walletInstance } = await BrowserWallet.enable(id);
  if (!walletInstance || !["getNetworkId", "getChangeAddress", "getBalance", "signData"].every(
    (method) => typeof Reflect.get(walletInstance, method) === "function",
  )) {
    throw new Error("This wallet does not support the required CIP-30 methods.");
  }
  return walletInstance;
}

export function walletErrorCode(error: unknown) {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "number") {
    return error.code;
  }
  // MeshJS 2.0 wraps enable failures in an Error rather than passing through the CIP-30 object.
  const prefix = "[BrowserWallet] An error occurred during enable: ";
  if (error instanceof Error && error.message.startsWith(prefix) && error.message.length < 4096) {
    try {
      const parsed: { code?: unknown } | null = JSON.parse(error.message.slice(prefix.length, -1));
      return typeof parsed?.code === "number" ? parsed.code : null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function readWallet(api: Cip30Wallet): Promise<WalletSnapshot> {
  const [networkId, rawPayment, rawRewards] = await Promise.all([
    api.getNetworkId(), api.getChangeAddress(),
    api.getRewardAddresses?.().catch((error: unknown) => {
      if (walletErrorCode(error) === -4 || walletErrorCode(error) === -3) throw error;
      return [];
    }) ?? [],
  ]);
  const payment = parseCardanoAddress(rawPayment);
  if ((networkId !== 0 && networkId !== 1) || payment?.kind !== "payment" || payment.networkId !== networkId) {
    throw new Error("The wallet returned inconsistent network or address information.");
  }
  const rewards = rawRewards.flatMap((raw) => {
    const reward = parseCardanoAddress(raw);
    return reward?.networkId === networkId && reward.kind === "stake" ? [reward] : [];
  });
  return { networkId, payment, rewards };
}

export function walletFingerprint(value: WalletSnapshot) {
  return [value.networkId, value.payment.address, ...value.rewards.map((reward) => reward.address).sort()].join(":");
}

export function encodedWalletProof(api: Cip30Wallet, signer: CardanoAddress, message: string) {
  // The raw CIP-30 API expects address first, with both fields in hexadecimal.
  return api.signData(hex.encode(signer.bytes), hex.encode(new TextEncoder().encode(message)));
}

function quantity(value: unknown) {
  if (typeof value === "bigint" && value >= 0n) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  throw new Error("Invalid wallet balance quantity");
}

export async function readWalletBalance(api: Cip30Wallet): Promise<WalletBalance> {
  const encoded = await api.getBalance();
  if (encoded.length > 524288 || encoded.length % 2 !== 0 || !/^[a-f0-9]+$/i.test(encoded)) {
    throw new Error("Invalid wallet balance encoding");
  }
  const value: unknown = decode(hex.decode(encoded.toLowerCase()), { useMaps: true, strict: true, rejectDuplicateMapKeys: true });
  if (!Array.isArray(value)) return { lovelace: quantity(value), assets: [] };
  if (value.length !== 2 || !(value[1] instanceof Map)) throw new Error("Invalid wallet asset map");
  const assets = new Map<string, bigint>();
  for (const [policy, tokens] of value[1]) {
    if (!(policy instanceof Uint8Array) || policy.length !== 28 || !(tokens instanceof Map)) {
      throw new Error("Invalid native asset policy");
    }
    for (const [name, amount] of tokens) {
      if (!(name instanceof Uint8Array) || name.length > 32) throw new Error("Invalid native asset name");
      const unit = hex.encode(policy) + "." + hex.encode(name);
      if (assets.has(unit)) throw new Error("Duplicate native asset");
      assets.set(unit, quantity(amount));
    }
  }
  return {
    lovelace: quantity(value[0]),
    assets: Array.from(assets, ([unit, amount]) => ({ unit, quantity: amount })),
  };
}

export function formatAda(lovelace: bigint) {
  const whole = lovelace / 1_000_000n;
  const fraction = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return whole.toLocaleString("en-US") + (fraction ? "." + fraction : "");
}
