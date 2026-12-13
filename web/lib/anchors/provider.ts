import "server-only";
import { z } from "zod";
import { parseCardanoAddress } from "@/lib/cardano/address";
import { assetUnit, outputRef, txHash, units } from "@/lib/payments/contracts";
import { paymentsConfig, type ChainProvider } from "@/lib/payments/provider";
import { blockfrost } from "@/lib/payments/provider";
import { SocialFailure } from "@/lib/social-signing/errors";
import {
  ANCHOR_METADATA_LABEL,
  anchorChainMetadataSchema,
  credentialHashHex,
  DEFAULT_MAX_BATCH_SIZE,
  MAX_ALLOWED_BATCH_SIZE,
  type AnchorChainMetadata,
} from "./contracts";

const metadataEntrySchema = z.object({
  label: z.string().regex(/^\d+$/),
  json_metadata: z.unknown(),
});

const numberText = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER));
const blockSchema = z.object({ hash: txHash, height: numberText, slot: numberText });
const anyTestnetAddress = z.string().max(160).refine((value) => {
  const parsed = parseCardanoAddress(value);
  return parsed !== null && parsed.networkId === 0 && parsed.kind === "payment" && parsed.address === value;
});
const amountSchema = z.array(z.object({ unit: assetUnit, quantity: units })).min(1).max(1024);
const utxoRowSchema = z.object({
  address: anyTestnetAddress,
  amount: amountSchema,
  output_index: outputRef.shape.index,
  data_hash: txHash.nullish(),
  inline_datum: z.string().nullish(),
  reference_script_hash: z.string().nullish(),
  collateral: z.boolean().optional(),
  reference: z.boolean().optional(),
});
const inputRowSchema = utxoRowSchema.extend({ tx_hash: txHash });
const txInfoSchema = z.object({
  hash: txHash, block: txHash, block_height: numberText, slot: numberText, fees: units, valid_contract: z.boolean(),
});
const txUtxosSchema = z.object({
  hash: txHash,
  inputs: z.array(inputRowSchema).max(64),
  outputs: z.array(utxoRowSchema).max(32),
});

export type AnchorChainTransaction = {
  hash: string;
  valid: boolean;
  blockHash: string;
  blockHeight: number;
  slot: number;
  fee: string;
  inputs: { txHash: string; index: number; address: string; value: Record<string, bigint> }[];
  outputs: { txHash: string; index: number; address: string; value: Record<string, bigint> }[];
  metadataEntries: { label: number; data: AnchorChainMetadata | null }[];
};

export type AnchorProvider = {
  tip(): Promise<{ hash: string; height: number; slot: number }>;
  canonicalBlock(height: number): Promise<{ hash: string; height: number; slot: number } | null>;
  params(): ReturnType<ChainProvider["params"]>;
  coins(address: string): ReturnType<ChainProvider["coins"]>;
  transactionWithMetadata(hash: string): Promise<AnchorChainTransaction | null>;
};

export function anchorConfig() {
  const chain = paymentsConfig();
  const rawCreds = (process.env.ANCHOR_OPERATOR_CREDENTIALS ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  const operatorCredentials = new Set(
    rawCreds.filter((cred) => credentialHashHex.safeParse(cred).success),
  );
  const rawMax = Number(process.env.ANCHOR_MAX_BATCH_SIZE ?? String(DEFAULT_MAX_BATCH_SIZE));
  const maxBatchSize = Number.isSafeInteger(rawMax) && rawMax >= 1 && rawMax <= MAX_ALLOWED_BATCH_SIZE
    ? rawMax
    : DEFAULT_MAX_BATCH_SIZE;
  return {
    chain,
    operatorCredentials,
    maxBatchSize,
  };
}

export function isAuthorizedOperatorCredential(credentialHash: string, allowed: Set<string>): boolean {
  return credentialHashHex.safeParse(credentialHash).success && allowed.has(credentialHash.toLowerCase());
}

export function blockfrostAnchor(key: string, request = fetch): AnchorProvider {
  const base = blockfrost(key, request);

  async function get<T>(path: string, schema: z.ZodType<T>, timeout = 10_000) {
    try {
      const response = await request("https://cardano-preprod.blockfrost.io/api/v0/" + path, {
        headers: { project_id: key }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeout),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error();
      return schema.parse(await response.json());
    } catch {
      throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "The Cardano Preprod provider is unavailable. Try reconciling again later.");
    }
  }

  return {
    tip: () => base.tip(),
    canonicalBlock: (height) => get("blocks/" + numberText.parse(height), blockSchema),
    params: () => base.params(),
    coins: (address) => base.coins(address),
    async transactionWithMetadata(hash) {
      const id = txHash.parse(hash);
      const info = await get("txs/" + id, txInfoSchema);
      if (!info) return null;
      const [io, rawMeta] = await Promise.all([
        get("txs/" + id + "/utxos", txUtxosSchema),
        get("txs/" + id + "/metadata", z.array(metadataEntrySchema).max(32)),
      ]);
      if (!io) throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "Preprod transaction indexing is incomplete.");
      if (info.hash !== id || io.hash !== id) return null;
      const toValue = (items: z.infer<typeof amountSchema>) =>
        Object.fromEntries(items.map((item) => [item.unit, BigInt(item.quantity)]));

      const metadataEntries = (rawMeta ?? []).map((entry) => {
        const label = Number(entry.label);
        if (label !== ANCHOR_METADATA_LABEL) {
          return { label, data: null };
        }
        const parsed = anchorChainMetadataSchema.safeParse(entry.json_metadata);
        return { label, data: parsed.success ? parsed.data : null };
      });

      return {
        hash: info.hash,
        valid: info.valid_contract,
        blockHash: info.block,
        blockHeight: info.block_height,
        slot: info.slot,
        fee: info.fees,
        inputs: io.inputs.map((x) => ({
          txHash: x.tx_hash, index: x.output_index, address: x.address, value: toValue(x.amount),
        })),
        outputs: io.outputs.map((x) => ({
          txHash: id, index: x.output_index, address: x.address, value: toValue(x.amount),
        })),
        metadataEntries,
      };
    },
  };
}
