import { parseCardanoAddress } from "@/lib/cardano/address";
import { encodedWalletProof, type Cip30Wallet } from "@/lib/cardano/browser-wallet";
import { refKey, txHash } from "@/lib/payments/contracts";
import { readWalletCoin, type Coin } from "@/lib/payments/ledger";
import { requestSocial } from "@/lib/social-signing/client";
import type { AnchorBatchSummary } from "./contracts";

function anchorMethods(api: Cip30Wallet) {
  if (!api.getUtxos || !api.signTx || !api.submitTx) {
    throw new Error("This wallet does not support CIP-30 anchor transactions.");
  }
  return {
    getUtxos: api.getUtxos.bind(api),
    signTx: api.signTx.bind(api),
    submitTx: api.submitTx.bind(api),
  };
}

export async function selectOperatorFundingInputs(api: Cip30Wallet, signerAddress: string) {
  const methods = anchorMethods(api);
  if ((await api.getNetworkId()) !== 0) {
    throw new Error("Switch your wallet to Cardano Preprod.");
  }
  const raw = (await methods.getUtxos()) ?? [];
  const coins = new Map<string, Coin>();
  for (const item of raw.slice(0, 256)) {
    try {
      const coin = readWalletCoin(item);
      if (coin.address === signerAddress) coins.set(refKey(coin), coin);
    } catch {
      // Only ordinary key-controlled UTxOs qualify.
    }
  }
  const list = [...coins.values()]
    .sort((a, b) => (a.value.lovelace < b.value.lovelace ? 1 : -1))
    .slice(0, 32);
  if (!list.length) {
    throw new Error("No spendable Preprod UTxOs were found at the connected operator address.");
  }
  return list.map(({ txHash: h, index }) => ({ txHash: h, index }));
}

export async function signAnchorChallenge(api: Cip30Wallet, signerAddress: string, message: string) {
  const addr = parseCardanoAddress(signerAddress);
  if (!addr) throw new Error("Operator address could not be parsed.");
  return encodedWalletProof(api, addr, message);
}

export async function signAndSubmitAnchorBatch(
  api: Cip30Wallet,
  batch: AnchorBatchSummary,
  unsigned: string,
  onProgress: (batch: AnchorBatchSummary) => void,
) {
  const methods = anchorMethods(api);
  const witness = await methods.signTx(unsigned, true);
  const reserved = await requestSocial<{ batch: AnchorBatchSummary; signed: string }>(
    `admin/anchors/${batch.id}/reserve`,
    { witness },
  );
  if (reserved.batch.id !== batch.id || reserved.batch.status !== "submission_uncertain") {
    throw new Error("Anchor submission could not be reserved.");
  }
  onProgress(reserved.batch);
  const hash = txHash.parse(await methods.submitTx(reserved.signed));
  return requestSocial<{ batch: AnchorBatchSummary }>(
    `admin/anchors/${batch.id}/submitted`,
    { hash },
  );
}
