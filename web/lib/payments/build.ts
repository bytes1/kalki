import "server-only";
import { minCoin, networkId, output, TxBuilder, validity } from "@meshsdk/transaction";
import { SocialFailure } from "@/lib/social-signing/errors";
import { lovelace, paymentAddress, refKey } from "./contracts";
import { assertConservation, inspectPayment, valuesEqual, type Coin, type PaymentShape } from "./ledger";
import type { ChainProvider, ChainTransaction } from "./provider";

export async function buildPayment(
  expected: Omit<PaymentShape, "outputLovelace">, coins: Coin[], params: Awaited<ReturnType<ChainProvider["params"]>>, expiresSlot: number,
) {
  const sender = paymentAddress(expected.sender);
  if (!sender || !coins.length || coins.some((coin) => coin.address !== sender.address)) {
    throw new SocialFailure(409, "NO_PREPROD_INPUTS", "No matching spendable Preprod inputs were found for this payment key.");
  }
  const wanted = { [expected.asset]: BigInt(expected.amount) };
  const recipient = output({ address: expected.recipient, value: wanted });
  const minimum = minCoin(recipient, params);
  if (expected.asset === lovelace && wanted.lovelace < minimum) {
    throw new SocialFailure(400, "MINIMUM_ADA", "This output needs at least " + minimum + " lovelace.");
  }
  const actualCoin = expected.asset === lovelace ? wanted.lovelace : minimum;
  try {
    const builder = new TxBuilder({ network: "preprod", params, evaluator: null });
    const built = await builder.build([
      output({ address: expected.recipient, value: { ...wanted, lovelace: actualCoin } }),
      validity({ invalidHereafter: expiresSlot }), networkId({ network: "testnet" }),
    ], { payer: { changeAddress: expected.sender, utxos: coins.map((coin) => ({
      txHash: coin.txHash, outputIndex: coin.index, address: coin.address, value: { ...coin.value, lovelace: coin.value.lovelace },
    })) } });
    const shape = { ...expected, outputLovelace: String(actualCoin) };
    const parsed = inspectPayment(built.tx, shape);
    if (parsed.hash !== built.txHash || parsed.fee !== built.fee || parsed.expiresSlot !== expiresSlot) throw new Error();
    const selected = parsed.inputs.map((ref) => coins.find((coin) => refKey(coin) === refKey(ref)));
    if (selected.some((coin) => !coin)) throw new Error();
    assertConservation(selected as Coin[], parsed.outputs, parsed.fee);
    return { unsigned: built.tx, hash: parsed.hash, fee: String(parsed.fee), minLovelace: String(minimum),
      outputLovelace: shape.outputLovelace, expiresSlot };
  } catch (cause) {
    throw Object.assign(new SocialFailure(409, "BUILD_FAILED", "A simple Preprod transaction could not be built. Check funds, fees, and available UTxOs."), { cause });
  }
}

export function matchChainPayment(chain: ChainTransaction, unsigned: string, expected: PaymentShape, credential: string) {
  const parsed = inspectPayment(unsigned, expected);
  if (!chain.valid || parsed.hash !== chain.hash || chain.fee !== String(parsed.fee) ||
    !Number.isSafeInteger(chain.slot) || chain.slot >= parsed.expiresSlot ||
    chain.inputs.length !== parsed.inputs.length || chain.outputs.length !== parsed.outputs.length ||
    parsed.inputs.some((input) => chain.inputs.filter((x) => refKey(x) === refKey(input)).length !== 1) ||
    chain.inputs.some((x) => paymentAddress(x.address)?.credentialHash !== credential || x.address !== expected.sender) ||
    chain.outputs.some(({ index, address, value }) => {
      const output = parsed.outputs[index];
      return !output || output.address !== address || !valuesEqual(output.value, value);
    }) || new Set(chain.outputs.map(({ index }) => index)).size !== chain.outputs.length) return null;
  try { assertConservation(chain.inputs, chain.outputs, parsed.fee); }
  catch { return null; }
  return { index: parsed.outputIndex, asset: expected.asset, amount: expected.amount, address: expected.recipient };
}
