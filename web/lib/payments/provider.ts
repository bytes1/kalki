import "server-only";
import { z } from "zod";
import type { TxBuilder } from "@meshsdk/transaction";
import { assetUnit, lovelace, outputRef, paymentAddress, txHash, units, type AssetMetadata } from "./contracts";
import type { Coin, Value } from "./ledger";
import { SocialFailure } from "@/lib/social-signing/errors";
import { safeText } from "@/lib/social-signing/validation";

const numberText = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER));
const block = z.object({ hash: txHash, height: numberText, slot: numberText });
const parameters = z.object({
  epoch: numberText, min_fee_a: numberText, min_fee_b: numberText,
  max_tx_size: numberText, max_val_size: numberText, coins_per_utxo_size: numberText,
}).refine((x) => x.coins_per_utxo_size > 0 && x.max_tx_size > 0 && x.min_fee_b > 0);
const address = z.string().max(160).refine((value) => paymentAddress(value)?.address === value);
const amount = z.array(z.object({ unit: assetUnit, quantity: units })).min(1).max(1024)
  .refine((v) => new Set(v.map((a) => a.unit)).size === v.length);
const row = z.object({
  address, amount, output_index: outputRef.shape.index,
  data_hash: txHash.nullish(), inline_datum: z.string().nullish(), reference_script_hash: z.string().nullish(),
  collateral: z.boolean().optional(), reference: z.boolean().optional(),
});
const plain = (item: z.infer<typeof row>) => !item.collateral && !item.reference && !item.data_hash && !item.inline_datum && !item.reference_script_hash;
const values = (assets: z.infer<typeof amount>): Value => Object.fromEntries(assets.map((entry) => [entry.unit, BigInt(entry.quantity)]));
const inputs = row.extend({ tx_hash: txHash });
const txInfo = z.object({ hash: txHash, block: txHash, block_height: numberText, slot: numberText, fees: units, valid_contract: z.boolean() });
const txUtxos = z.object({ hash: txHash, inputs: z.array(inputs).max(32), outputs: z.array(row).max(8) });
const registryAsset = z.object({ asset: assetUnit, metadata: z.object({
  name: z.string().min(1).max(64).refine(safeText), decimals: z.number().int().min(0).max(19),
}).nullish() });
type Protocol = NonNullable<TxBuilder["params"]>;

export type ChainTransaction = {
  hash: string; valid: boolean; blockHash: string; blockHeight: number; slot: number; fee: string;
  inputs: Coin[]; outputs: (Coin & { index: number })[];
};
export type ChainProvider = {
  tip(): Promise<z.infer<typeof block>>;
  canonicalBlock(height: number): Promise<z.infer<typeof block> | null>;
  params(): Promise<Protocol>;
  coins(address: string): Promise<Coin[]>;
  transaction(hash: string): Promise<ChainTransaction | null>;
  metadata?(unit: string): Promise<AssetMetadata | null>;
};

export function paymentsConfig() {
  const key = process.env.BLOCKFROST_PROJECT_ID?.trim();
  const depth = Number(process.env.CARDANO_CONFIRMATIONS ?? "3");
  return key?.startsWith("preprod") && /^[a-zA-Z0-9]+$/.test(key) &&
    (process.env.CARDANO_PROVIDER ?? "blockfrost") === "blockfrost" &&
    (process.env.CARDANO_NETWORK ?? "preprod") === "preprod" &&
    Number.isSafeInteger(depth) && depth >= 2 && depth <= 100 ? { key, depth } : null;
}

export function blockfrost(key: string, request = fetch): ChainProvider {
  async function get<T>(path: string, schema: z.ZodType<T>, timeout = 10_000) {
    try {
      const response = await request("https://cardano-preprod.blockfrost.io/api/v0/" + path, {
        headers: { project_id: key }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeout),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error();
      return schema.parse(await response.json());
    } catch {
      throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "The Preprod provider is unavailable. Check the same payment again later.");
    }
  }
  return {
    async tip() {
      const head = await get("blocks/latest", block);
      if (!head) throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "No Preprod chain tip is available.");
      return head;
    },
    canonicalBlock(height) { return get("blocks/" + numberText.parse(height), block); },
    async params() {
      const p = await get("epochs/latest/parameters", parameters);
      if (!p) throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "Preprod protocol parameters are unavailable.");
      // This builder uses key inputs and simple outputs. Script execution and deposit fields are unused.
      return { epoch: p.epoch, minFeeA: p.min_fee_a, minFeeB: p.min_fee_b, maxTxSize: p.max_tx_size,
        maxValSize: p.max_val_size, coinsPerUtxoSize: p.coins_per_utxo_size,
        maxBlockSize: 0, maxBlockHeaderSize: 0, keyDeposit: 0, poolDeposit: 0, decentralisation: 0,
        minPoolCost: "0", priceMem: 0, priceStep: 0, maxTxExMem: "0", maxTxExSteps: "0",
        maxBlockExMem: "0", maxBlockExSteps: "0", collateralPercent: 0, maxCollateralInputs: 0, minFeeRefScriptCostPerByte: 0 };
    },
    async coins(funder) {
      const result = await get("addresses/" + address.parse(funder) + "/utxos?count=100&order=desc", z.array(inputs).max(100));
      return (result ?? []).filter(plain).map((x) => ({
        txHash: x.tx_hash, index: x.output_index, address: x.address, value: values(x.amount),
      }));
    },
    async metadata(unit) {
      if (unit === lovelace || !assetUnit.safeParse(unit).success) return null;
      const record = await get("assets/" + unit, registryAsset, 2000).catch(() => null);
      return record?.asset === unit ? record.metadata ?? null : null;
    },
    async transaction(hash) {
      const id = txHash.parse(hash);
      const info = await get("txs/" + id, txInfo);
      if (!info) return null;
      const io = await get("txs/" + id + "/utxos", txUtxos);
      if (!io) throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "Preprod transaction indexing is incomplete.");
      const plainTx = info.valid_contract && info.hash === id && io.hash === id && io.inputs.every(plain) && io.outputs.every(plain);
      return {
        hash: info.hash, blockHash: info.block, blockHeight: info.block_height, slot: info.slot, fee: info.fees, valid: plainTx,
        inputs: io.inputs.map((x) => ({ txHash: x.tx_hash, index: x.output_index, address: x.address, value: values(x.amount) })),
        outputs: io.outputs.map((x) => ({ txHash: id, index: x.output_index, address: x.address, value: values(x.amount) })),
      };
    },
  };
}
