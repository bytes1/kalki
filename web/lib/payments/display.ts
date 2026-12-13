import { formatAda } from "@/lib/cardano/browser-wallet";
import { lovelace, type AssetMetadata } from "./contracts";

export function paymentAmount(asset: string, amount: string, metadata?: AssetMetadata | null) {
  if (asset === lovelace) return formatAda(BigInt(amount)) + " ADA";
  const raw = `${amount} raw units · ${asset}`;
  if (!metadata) return raw;
  const { decimals, name } = metadata;
  const digits = amount.padStart(decimals + 1, "0");
  const decimalAmount = decimals ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}` : amount;
  return `${decimalAmount} ${name} · ${raw}`;
}
