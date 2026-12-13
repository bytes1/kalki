import { parseCardanoAddress } from "@/lib/cardano/address";
import { encodedWalletProof, type Cip30Wallet } from "@/lib/cardano/browser-wallet";
import { lovelace, refKey, txHash } from "@/lib/payments/contracts";
import { readWalletCoin, type Coin } from "@/lib/payments/ledger";
import { requestSocial } from "@/lib/social-signing/client";
import { MIN_COLLATERAL_LOVELACE, type OnchainProfileView, type OnchainUpdateView } from "./contracts";

export type WalletCollateralApi = Cip30Wallet & {
  getCollateral?: (params?: { amount?: string }) => Promise<string[] | null | undefined>;
};

function walletTxMethods(api: WalletCollateralApi) {
  if (!api.getUtxos || !api.signTx || !api.submitTx) {
    throw new Error("This wallet does not support CIP-30 smart-contract transactions.");
  }
  return {
    getUtxos: api.getUtxos.bind(api),
    getCollateral: api.getCollateral?.bind(api),
    signTx: api.signTx.bind(api),
    submitTx: api.submitTx.bind(api),
  };
}

async function readWalletCoinsForAddress(api: WalletCollateralApi, targetAddress: string): Promise<{
  all: Coin[];
  collateral: Coin[];
}> {
  const methods = walletTxMethods(api);
  if ((await api.getNetworkId()) !== 0) {
    throw new Error("Switch your wallet to Cardano Preprod.");
  }
  const [rawUtxos, rawColl] = await Promise.all([
    methods.getUtxos().then((v) => v ?? []),
    methods.getCollateral?.().catch(() => []) ?? Promise.resolve([]),
  ]);
  const parse = (list: string[]) => {
    const map = new Map<string, Coin>();
    for (const item of list.slice(0, 256)) {
      try {
        const coin = readWalletCoin(item);
        if (coin.address === targetAddress) map.set(refKey(coin), coin);
      } catch {
        // Ignore script/unsupported UTxOs.
      }
    }
    return [...map.values()];
  };
  const all = parse(rawUtxos);
  const explicitCollateral = parse(rawColl ?? []);
  return { all, collateral: explicitCollateral };
}

function isPureAdaCollateral(coin: Coin) {
  const keys = Object.keys(coin.value);
  return keys.length === 1 && keys[0] === lovelace && coin.value.lovelace >= MIN_COLLATERAL_LOVELACE;
}

function pickCollateral(explicit: Coin[], all: Coin[], avoidRef?: string): Coin | null {
  const sorted = (coins: Coin[]) =>
    coins
      .filter(isPureAdaCollateral)
      .sort((a, b) => {
        const aPref = a.value.lovelace <= 10_000_000n ? 0 : 1;
        const bPref = b.value.lovelace <= 10_000_000n ? 0 : 1;
        if (aPref !== bPref) return aPref - bPref;
        return a.value.lovelace < b.value.lovelace ? -1 : a.value.lovelace > b.value.lovelace ? 1 : 0;
      });
  for (const group of [sorted(explicit), sorted(all)]) {
    const distinct = avoidRef ? group.find((c) => refKey(c) !== avoidRef) : group[0];
    if (distinct) return distinct;
  }
  return null;
}

export async function selectMintInputs(api: WalletCollateralApi, ownerAddress: string) {
  const { all, collateral } = await readWalletCoinsForAddress(api, ownerAddress);
  if (!all.length) {
    throw new Error("No spendable Preprod UTxOs were found at the selected payment address.");
  }
  const pureAda = all.filter(isPureAdaCollateral);
  const byAdaDesc = [...all].sort((a, b) => (a.value.lovelace < b.value.lovelace ? 1 : -1));
  const seed = byAdaDesc[0];
  const coll = pickCollateral(collateral, all, refKey(seed)) ?? pickCollateral(collateral, pureAda);
  if (!coll) {
    throw new Error(
      "No suitable pure-ADA collateral UTxO (>= 2 ADA, 5 ADA recommended) was found. Configure collateral in your Cardano wallet settings and try again; Kalki does not automatically create collateral transactions.",
    );
  }
  const selected = byAdaDesc.slice(0, 32);
  if (!selected.some((c) => refKey(c) === refKey(coll))) {
    selected.pop();
    selected.push(coll);
  }
  return {
    seed: { txHash: seed.txHash, index: seed.index },
    collateral: { txHash: coll.txHash, index: coll.index },
    inputs: selected.map(({ txHash: h, index }) => ({ txHash: h, index })),
  };
}

export async function selectUpdateInputs(api: WalletCollateralApi, ownerAddress: string, userAssetUnit: string) {
  const { all, collateral } = await readWalletCoinsForAddress(api, ownerAddress);
  const userNftCoin = all.find((c) => c.value[userAssetUnit] === 1n);
  if (!userNftCoin) {
    throw new Error(
      "Your connected Preprod wallet does not currently hold this profile's label-222 user NFT at the verified payment address.",
    );
  }
  const coll = pickCollateral(collateral, all, refKey(userNftCoin));
  if (!coll) {
    throw new Error(
      "No suitable pure-ADA collateral UTxO (>= 2 ADA, 5 ADA recommended) was found. Configure collateral in your Cardano wallet settings and try again.",
    );
  }
  const funding = all
    .filter((c) => refKey(c) !== refKey(userNftCoin) && refKey(c) !== refKey(coll))
    .sort((a, b) => (a.value.lovelace < b.value.lovelace ? 1 : -1))
    .slice(0, 30);
  const combined = [userNftCoin, coll, ...funding];
  return {
    collateral: { txHash: coll.txHash, index: coll.index },
    inputs: combined.map(({ txHash: h, index }) => ({ txHash: h, index })),
  };
}

export async function signChallengeForAction(
  api: WalletCollateralApi,
  challenge: { identityAddress: string; ownerAddress: string; message: string },
) {
  const identityAddr = parseCardanoAddress(challenge.identityAddress);
  const ownerAddr = parseCardanoAddress(challenge.ownerAddress);
  if (!identityAddr || !ownerAddr) {
    throw new Error("The wallet authorization addresses could not be verified.");
  }
  const identity = await encodedWalletProof(api, identityAddr, challenge.message);
  if (challenge.identityAddress === challenge.ownerAddress) {
    return { identity };
  }
  const payment = await encodedWalletProof(api, ownerAddr, challenge.message);
  return { identity, payment };
}

export async function signAndSubmitMint(
  api: WalletCollateralApi,
  expectedTxHash: string,
  onProgress: (registration: OnchainProfileView) => void,
) {
  const methods = walletTxMethods(api);
  const { registration, unsigned } = await requestSocial<{ registration: OnchainProfileView; unsigned: string }>(
    "onchain-profile/mint/approval",
  );
  if (registration.mintTransactionHash !== expectedTxHash || registration.status !== "awaiting_approval") {
    throw new Error("The prepared mint transaction changed. Review it again before signing.");
  }
  const witness = await methods.signTx(unsigned, true);
  const reserved = await requestSocial<{ registration: OnchainProfileView; signed: string }>(
    "onchain-profile/mint/reserve",
    { witness },
  );
  if (reserved.registration.mintTransactionHash !== expectedTxHash || reserved.registration.status !== "submission_uncertain") {
    throw new Error("Mint submission could not be reserved. Check your stored status.");
  }
  onProgress(reserved.registration);
  const submittedHash = txHash.parse(await methods.submitTx(reserved.signed));
  return requestSocial<{ registration: OnchainProfileView }>("onchain-profile/mint/submitted", { hash: submittedHash });
}

export async function signAndSubmitMetadataUpdate(
  api: WalletCollateralApi,
  update: OnchainUpdateView,
  unsigned: string,
  onProgress: (registration: OnchainProfileView) => void,
) {
  const methods = walletTxMethods(api);
  const witness = await methods.signTx(unsigned, true);
  const reserved = await requestSocial<{ registration: OnchainProfileView; update: OnchainUpdateView; signed: string }>(
    `onchain-profile/updates/${update.id}/reserve`,
    { witness },
  );
  if (reserved.update.txHash !== update.txHash || reserved.update.status !== "submission_uncertain") {
    throw new Error("Metadata update submission could not be reserved.");
  }
  onProgress(reserved.registration);
  const submittedHash = txHash.parse(await methods.submitTx(reserved.signed));
  return requestSocial<{ registration: OnchainProfileView; update: OnchainUpdateView }>(
    `onchain-profile/updates/${update.id}/submitted`,
    { hash: submittedHash },
  );
}
