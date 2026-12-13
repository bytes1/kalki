import { z } from "zod";
import { parseCardanoAddress } from "@/lib/cardano/address";
import { safeText, publicId } from "@/lib/social-signing/validation";

export const lovelace = "lovelace";
export const assetUnit = z.string().regex(/^(?:lovelace|[a-f0-9]{56}(?:[a-f0-9]{2}){0,32})$/);
export const units = z.string().regex(/^[1-9][0-9]{0,19}$/).refine((v) => BigInt(v) <= 18_446_744_073_709_551_615n, "Quantity exceeds ledger range.");
export const txHash = z.string().regex(/^[a-f0-9]{64}$/);
export const requestToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const outputRef = z.strictObject({ txHash, index: z.number().int().min(0).max(65_535) });
export const statuses = ["created", "awaiting_approval", "submission_uncertain", "submitted", "included", "confirmed",
  "cancelled", "expired", "failed", "reconciliation_required"] as const;
export const paymentTypes = ["transfer", "publication_tip", "creator_tip", "payment_request"] as const;
export type PaymentType = typeof paymentTypes[number];
export type PaymentStatus = typeof statuses[number];

export function paymentAddress(value: string) {
  const address = parseCardanoAddress(value);
  return address?.kind === "payment" && address.credentialHash && address.networkId === 0 ? address : null;
}

export const destinationInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("set"), address: z.string().max(160) }),
  z.strictObject({ action: z.literal("disable") }),
]);
export const proofInput = z.strictObject({
  key: z.string().regex(/^(?:[a-f0-9]{2}){1,1024}$/i),
  signature: z.string().regex(/^(?:[a-f0-9]{2}){1,4096}$/i),
});
export const destinationVerify = z.strictObject({ id: publicId, identity: proofInput, payment: proofInput.optional() });

const send = { id: publicId, sender: z.string().max(160) };
const value = { asset: assetUnit, amount: units };
export const intentInput = z.discriminatedUnion("type", [
  z.strictObject({ ...send, ...value, type: z.enum(["transfer", "creator_tip"]), handle: z.string().max(24), destinationId: publicId }),
  z.strictObject({ ...send, ...value, type: z.literal("publication_tip"), publicationId: publicId, destinationId: publicId }),
  z.strictObject({ ...send, type: z.literal("payment_request"), token: requestToken }),
]);
export const bindInput = z.strictObject({ proof: proofInput, inputs: z.array(outputRef).min(1).max(32).refine((refs) =>
  new Set(refs.map(refKey)).size === refs.length) });
export const requestInput = z.strictObject({
  ...value, description: z.string().max(120).refine(safeText), minutes: z.number().int().min(5).max(10_080),
});

export function refKey(r: z.infer<typeof outputRef>) { return r.txHash + "#" + r.index; }

export function toAmount(asset: string, value: string): string {
  if (asset === lovelace) {
    if (!/^(?:0|[1-9][0-9]{0,10})(?:\.[0-9]{1,6})?$/.test(value)) throw new Error("Enter an ADA amount with up to six decimal places.");
    const [whole, fraction = ""] = value.split(".");
    const amount = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
    if (amount > 45_000_000_000_000_000n) throw new Error("ADA amount exceeds the ledger supply.");
    return units.parse(String(amount));
  }
  return units.parse(value);
}

export function validAmount(asset: string, amount: string) {
  return asset !== lovelace || BigInt(amount) <= 45_000_000_000_000_000n;
}

export function explorer(hash: string) { return "https://preprod.cardanoscan.io/transaction/" + txHash.parse(hash); }

export type Recipient = { profileId: string; handle: string; displayName: string; destinationId: string; address: string; version: number };
export type IntentView = {
  id: string; type: PaymentType; status: PaymentStatus; sender: string; recipient: Recipient; asset: string; amount: string;
  expiresAt: string; hash: string | null; fee: string | null; outputLovelace: string | null; minLovelace: string | null;
  confirmations: number; requiredConfirmations: number;
  receipt?: { outputIndex: number; blockHeight: number; blockHash: string; confirmedAt: string };
};
export type RequestView = { token: string; recipient: Recipient; asset: string; amount: string; description: string; expiresAt: string };
export type AssetMetadata = { name: string; decimals: number };
