import "server-only";
import { DEFAULT_V3_COST_MODEL_LIST, type Protocol } from "@meshsdk/common";
import { z } from "zod";
import { parseCardanoAddress } from "@/lib/cardano/address";
import { assetUnit, outputRef, txHash, units } from "@/lib/payments/contracts";
import type { Value } from "@/lib/payments/ledger";
import { paymentsConfig } from "@/lib/payments/provider";
import { SocialFailure } from "@/lib/social-signing/errors";
import { assetUnit120 } from "./contracts";

const numberText = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER));
const floatText = z.union([z.number(), z.string().regex(/^\d+(?:\.\d+)?$/).transform(Number)])
  .pipe(z.number().finite().min(0));
const blockSchema = z.object({ hash: txHash, height: numberText, slot: numberText });
const anyTestnetAddress = z.string().max(160).refine((value) => {
  const parsed = parseCardanoAddress(value);
  return parsed !== null && parsed.networkId === 0 && parsed.kind === "payment" && parsed.address === value;
});
const amountSchema = z.array(z.object({ unit: assetUnit, quantity: units })).min(1).max(1024)
  .refine((v) => new Set(v.map((a) => a.unit)).size === v.length);
const utxoRowSchema = z.object({
  address: anyTestnetAddress,
  amount: amountSchema,
  output_index: outputRef.shape.index,
  data_hash: txHash.nullish(),
  inline_datum: z.string().max(32_768).nullish(),
  reference_script_hash: z.string().max(128).nullish(),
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
const assetHolderSchema = z.object({ address: anyTestnetAddress, quantity: units });
const protocolSchema = z.object({
  epoch: numberText,
  min_fee_a: numberText,
  min_fee_b: numberText,
  max_tx_size: numberText,
  max_val_size: numberText,
  coins_per_utxo_size: numberText,
  max_block_size: numberText.optional().default(90_112),
  max_block_header_size: numberText.optional().default(1_100),
  key_deposit: numberText.optional().default(2_000_000),
  pool_deposit: numberText.optional().default(500_000_000),
  min_pool_cost: z.string().regex(/^\d+$/).optional().default("170000000"),
  price_mem: floatText,
  price_step: floatText,
  max_tx_ex_mem: z.union([z.string().regex(/^\d+$/), z.number().int().transform(String)]),
  max_tx_ex_steps: z.union([z.string().regex(/^\d+$/), z.number().int().transform(String)]),
  max_block_ex_mem: z.union([z.string().regex(/^\d+$/), z.number().int().transform(String)]).optional().default("62000000"),
  max_block_ex_steps: z.union([z.string().regex(/^\d+$/), z.number().int().transform(String)]).optional().default("20000000000"),
  collateral_percent: numberText,
  max_collateral_inputs: numberText,
  min_fee_ref_script_cost_per_byte: floatText.optional().default(15),
  cost_models_raw: z.object({
    PlutusV1: z.array(z.number().int()).optional(),
    PlutusV2: z.array(z.number().int()).optional(),
    PlutusV3: z.array(z.number().int()).optional(),
  }).nullish(),
}).refine((x) => x.coins_per_utxo_size > 0 && x.max_tx_size > 0 && x.min_fee_b > 0 && x.price_mem > 0 && x.price_step > 0);

function toValue(assets: z.infer<typeof amountSchema>): Value {
  return Object.fromEntries(assets.map((entry) => [entry.unit, BigInt(entry.quantity)]));
}

export type ScriptUtxo = {
  txHash: string;
  index: number;
  address: string;
  value: Value;
  inlineDatum: string | null;
  dataHash: string | null;
  referenceScriptHash: string | null;
  collateral: boolean;
  reference: boolean;
};

export type ScriptChainTx = {
  hash: string;
  validContract: boolean;
  blockHash: string;
  blockHeight: number;
  slot: number;
  fee: string;
  inputs: ScriptUtxo[];
  outputs: ScriptUtxo[];
};

export type AssetHolder = { address: string; quantity: bigint };
export type ScriptProtocolBundle = { params: Protocol; costModels: number[][] };

export type OnchainProvider = {
  tip(): Promise<{ hash: string; height: number; slot: number }>;
  canonicalBlock(height: number): Promise<{ hash: string; height: number; slot: number } | null>;
  scriptParams(): Promise<ScriptProtocolBundle>;
  addressUtxos(address: string): Promise<ScriptUtxo[]>;
  assetUtxos(address: string, unit: string): Promise<ScriptUtxo[]>;
  assetHolders(unit: string): Promise<AssetHolder[]>;
  transaction(hash: string): Promise<ScriptChainTx | null>;
};

export function onchainConfig() {
  return paymentsConfig();
}

function mapUtxo(txHashValue: string, row: z.infer<typeof utxoRowSchema>): ScriptUtxo {
  return {
    txHash: txHashValue,
    index: row.output_index,
    address: row.address,
    value: toValue(row.amount),
    inlineDatum: row.inline_datum ?? null,
    dataHash: row.data_hash ?? null,
    referenceScriptHash: row.reference_script_hash ?? null,
    collateral: Boolean(row.collateral),
    reference: Boolean(row.reference),
  };
}

export function blockfrostOnchain(key: string, request = fetch): OnchainProvider {
  async function get<T>(path: string, schema: z.ZodType<T>, timeout = 10_000) {
    try {
      const response = await request("https://cardano-preprod.blockfrost.io/api/v0/" + path, {
        headers: { project_id: key }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeout),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error();
      return schema.parse(await response.json());
    } catch {
      throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "The Cardano Preprod provider is unavailable. Try verifying again later.");
    }
  }

  return {
    async tip() {
      const head = await get("blocks/latest", blockSchema);
      if (!head) throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "No Preprod chain tip is available.");
      return head;
    },
    canonicalBlock(height) {
      return get("blocks/" + numberText.parse(height), blockSchema);
    },
    async scriptParams() {
      const p = await get("epochs/latest/parameters", protocolSchema);
      if (!p) throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "Preprod protocol parameters are unavailable.");
      const v3 = p.cost_models_raw?.PlutusV3?.length ? p.cost_models_raw.PlutusV3 : DEFAULT_V3_COST_MODEL_LIST;
      return {
        params: {
          epoch: p.epoch,
          minFeeA: p.min_fee_a,
          minFeeB: p.min_fee_b,
          maxTxSize: p.max_tx_size,
          maxValSize: p.max_val_size,
          coinsPerUtxoSize: p.coins_per_utxo_size,
          maxBlockSize: p.max_block_size,
          maxBlockHeaderSize: p.max_block_header_size,
          keyDeposit: p.key_deposit,
          poolDeposit: p.pool_deposit,
          decentralisation: 0,
          minPoolCost: p.min_pool_cost,
          priceMem: p.price_mem,
          priceStep: p.price_step,
          maxTxExMem: p.max_tx_ex_mem,
          maxTxExSteps: p.max_tx_ex_steps,
          maxBlockExMem: p.max_block_ex_mem,
          maxBlockExSteps: p.max_block_ex_steps,
          collateralPercent: p.collateral_percent,
          maxCollateralInputs: p.max_collateral_inputs,
          minFeeRefScriptCostPerByte: p.min_fee_ref_script_cost_per_byte,
        },
        costModels: [p.cost_models_raw?.PlutusV1 ?? [], p.cost_models_raw?.PlutusV2 ?? [], v3],
      };
    },
    async addressUtxos(address) {
      const parsed = anyTestnetAddress.parse(address);
      const rows = await get(`addresses/${parsed}/utxos?count=100&order=desc`, z.array(inputRowSchema).max(100));
      return (rows ?? []).map((row) => mapUtxo(row.tx_hash, row));
    },
    async assetUtxos(address, unit) {
      const parsed = anyTestnetAddress.parse(address);
      const safeUnit = assetUnit120.parse(unit);
      const rows = await get(`addresses/${parsed}/utxos/${safeUnit}?count=10`, z.array(inputRowSchema).max(10));
      return (rows ?? []).map((row) => mapUtxo(row.tx_hash, row));
    },
    async assetHolders(unit) {
      const safeUnit = assetUnit120.parse(unit);
      const rows = await get(`assets/${safeUnit}/addresses?count=10`, z.array(assetHolderSchema).max(10));
      return (rows ?? []).map((row) => ({ address: row.address, quantity: BigInt(row.quantity) }));
    },
    async transaction(hash) {
      const id = txHash.parse(hash);
      const info = await get("txs/" + id, txInfoSchema);
      if (!info) return null;
      const io = await get("txs/" + id + "/utxos", txUtxosSchema);
      if (!io) throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "Preprod transaction indexing is incomplete.");
      if (info.hash !== id || io.hash !== id) return null;
      return {
        hash: info.hash,
        validContract: info.valid_contract,
        blockHash: info.block,
        blockHeight: info.block_height,
        slot: info.slot,
        fee: info.fees,
        inputs: io.inputs.map((row) => mapUtxo(row.tx_hash, row)),
        outputs: io.outputs.map((row) => mapUtxo(id, row)),
      };
    },
  };
}
