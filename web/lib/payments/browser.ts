import { encodedWalletProof, type Cip30Wallet } from "@/lib/cardano/browser-wallet";
import { requestSocial } from "@/lib/social-signing/client";
import { lovelace, paymentAddress, refKey, txHash, type AssetMetadata, type IntentView } from "./contracts";
import { assertConservation, attachPaymentWitness, inspectPayment, readWalletCoin, type Coin } from "./ledger";

export type UnsignedPayment = { intent: IntentView; unsigned: string; assetMetadata?: AssetMetadata | null };
export const paymentAction = <T>(id: string, action: string, body = {}) => requestSocial<T>(`payments/intents/${id}/${action}`, body);
export const pendingPayment = (status: IntentView["status"]) =>
  ["submission_uncertain", "submitted", "included", "reconciliation_required"].includes(status);

function methods(api: Cip30Wallet) {
  if (!api.getUtxos || !api.signTx || !api.submitTx) throw new Error("This wallet does not support CIP-30 payments.");
  return { getUtxos: api.getUtxos.bind(api), sign: api.signTx.bind(api), submit: api.submitTx.bind(api) };
}

async function walletCoins(api: Cip30Wallet) {
  const wallet = methods(api);
  if (await api.getNetworkId() !== 0) throw new Error("Switch your wallet to Cardano Preprod.");
  const raw = await wallet.getUtxos() ?? [];
  const coins = new Map<string, Coin>();
  for (const item of raw.slice(0, 256)) {
    try { const coin = readWalletCoin(item); coins.set(refKey(coin), coin); }
    catch { /* Only ordinary key-controlled inputs qualify. */ }
  }
  return [...coins.values()];
}

export async function selectFunding(api: Cip30Wallet, asset: string, quantity: string) {
  const groups = new Map<string, Coin[]>();
  for (const coin of await walletCoins(api)) {
    const group = groups.get(coin.address) ?? [];
    group.push(coin);
    groups.set(coin.address, group);
  }
  const sum = (coins: Coin[], unit: string) => coins.reduce((total, coin) => total + (coin.value[unit] ?? 0n), 0n);
  const rank = (coin: Coin) => asset !== lovelace && coin.value[asset] ? 1 : 0;
  const compare = (a: bigint, b: bigint) => a === b ? 0 : a < b ? 1 : -1;
  const selected = [...groups.values()].map((group) => group.sort((a, b) => rank(b) - rank(a) ||
    compare(a.value[asset] ?? 0n, b.value[asset] ?? 0n) || compare(a.value.lovelace, b.value.lovelace)).slice(0, 32))
    .filter((coins) => sum(coins, asset) >= BigInt(quantity)).sort((a, b) => compare(sum(a, lovelace), sum(b, lovelace)))[0];
  if (!selected) throw new Error("One payment address in your wallet must cover the selected amount and fees.");
  return { sender: selected[0].address, inputs: selected.map(({ txHash, index }) => ({ txHash, index })) };
}

export function proveFunding(api: Cip30Wallet, sender: string, message: string) {
  const address = paymentAddress(sender);
  if (!address) throw new Error("The funding address is unavailable.");
  return encodedWalletProof(api, address, message);
}

export async function submitReviewed(api: Cip30Wallet, reviewed: IntentView, progress: (intent: IntentView) => void) {
  const wallet = methods(api);
  const { intent, unsigned } = await paymentAction<UnsignedPayment>(reviewed.id, "approval");
  if (intent.hash !== reviewed.hash || intent.fee !== reviewed.fee || intent.outputLovelace !== reviewed.outputLovelace ||
      intent.amount !== reviewed.amount || intent.asset !== reviewed.asset || intent.sender !== reviewed.sender ||
      intent.recipient.address !== reviewed.recipient.address || intent.status !== "awaiting_approval" || !intent.outputLovelace) {
    throw new Error("The payment changed. Open it again to review the transaction.");
  }
  const parsed = inspectPayment(unsigned, { sender: intent.sender, recipient: intent.recipient.address,
    asset: intent.asset, amount: intent.amount, outputLovelace: intent.outputLovelace });
  if (parsed.hash !== intent.hash || String(parsed.fee) !== intent.fee) throw new Error("The transaction differs from the payment you reviewed.");
  const coins = await walletCoins(api);
  const byRef = new Map(coins.map((coin) => [refKey(coin), coin]));
  const inputs = parsed.inputs.map((ref) => byRef.get(refKey(ref))).filter((coin) => coin?.address === intent.sender) as Coin[];
  if (inputs.length !== parsed.inputs.length) throw new Error("Some inputs are unavailable in the connected Preprod wallet.");
  assertConservation(inputs, parsed.outputs, parsed.fee);
  const witness = await wallet.sign(unsigned, true);
  const signed = attachPaymentWitness(unsigned, witness, intent.sender);
  const reserved = await paymentAction<{ intent: IntentView }>(intent.id, "reserve", { witness });
  if (reserved.intent.id !== intent.id || reserved.intent.hash !== intent.hash || reserved.intent.status !== "submission_uncertain") {
    throw new Error("The submission could not be reserved. Check the original payment status.");
  }
  progress(reserved.intent);
  const hash = txHash.parse(await wallet.submit(signed));
  return paymentAction<{ intent: IntentView }>(intent.id, "submitted", { hash });
}
