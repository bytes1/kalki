import { hex } from "@scure/base";
import { encode } from "cborg";
import { blockfrost } from "@/lib/payments/provider";
import { walletFixture } from "./wallet";

export const paymentAsset = "ab".repeat(28) + "54455354";
export const unrelatedAsset = "cd".repeat(28) + "01";
export const slot = 110_000_000;
export const preprodParameters = {
  epoch: 240, min_fee_a: 44, min_fee_b: 155381, max_tx_size: 16384, max_val_size: 5000, coins_per_utxo_size: "4310",
};
export const protocol = () => blockfrost("preprodFixture", async () => Response.json(preprodParameters)).params();

export function paymentFixture() {
  const sender = walletFixture();
  const recipient = walletFixture();
  const coin = { txHash: "39".repeat(32), index: 1, address: sender.address,
    value: { lovelace: 20_000_000n, [paymentAsset]: 200n, [unrelatedAsset]: 8n } };
  const rawCoin = hex.encode(encode([[hex.decode(coin.txHash), coin.index], [sender.bytes, [coin.value.lovelace,
    new Map([[hex.decode(paymentAsset.slice(0, 56)), new Map([[hex.decode(paymentAsset.slice(56)), 200n]])],
      [hex.decode(unrelatedAsset.slice(0, 56)), new Map([[hex.decode(unrelatedAsset.slice(56)), 8n]])]]),
  ]]]));
  return { sender, recipient, coin, rawCoin };
}
