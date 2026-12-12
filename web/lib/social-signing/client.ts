import { encodedWalletProof, readWallet, walletFingerprint, type Cip30Wallet } from "@/lib/cardano/browser-wallet";
import { parseCardanoAddress } from "@/lib/cardano/address";
import type { WalletSession } from "@/lib/auth/contracts";
import {
  delegationClaims, profileUpdateScope, walletDelegationMessage, type AuthorizedDevice, type DelegationChallenge, type SocialScope,
} from "./contracts";
import { forgetDeviceKey, generateDeviceKey, proveDevicePossession, storeDeviceKey } from "./browser";

export class SocialRequestFailure extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

export async function requestSocial<T>(endpoint: string, body?: object, method?: "PUT" | "DELETE"): Promise<T> {
  const response = await fetch("/api/v1/" + endpoint, {
    cache: "no-store",
    credentials: "same-origin",
    ...(method && { method }),
    ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  }).catch(() => null);
  if (!response) throw new SocialRequestFailure(0, "Kalki could not reach the profile service. Try again.");
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new SocialRequestFailure(response.ok ? 0 : response.status, data?.error?.message ?? "Kalki could not complete this request.", data?.error?.code);
  }
  return data as T;
}

export async function authorizeBrowserDevice(
  api: Cip30Wallet,
  session: WalletSession,
  input: { actor: string; deviceId: string; label: string; replaces: string | null; scopes?: SocialScope[] },
) {
  const signer = parseCardanoAddress(session.verifiedAddress);
  const wallet = await readWallet(api);
  if (!signer?.credentialHash || wallet.networkId !== 0 ||
    ![wallet.payment, ...wallet.rewards].some((address) => address.address === signer.address)) {
    throw new Error("Connect the wallet that signed in to this Kalki account.");
  }
  const { publicKey, privateKey } = await generateDeviceKey();
  const { challenge } = await requestSocial<{ challenge: DelegationChallenge }>("delegations/challenge", {
    deviceId: input.deviceId, label: input.label, publicKey, replaces: input.replaces, scopes: input.scopes,
  });
  const claims = delegationClaims.parse(challenge.claims);
  if (claims.actor !== input.actor || claims.address !== signer.address || claims.credentialHash !== signer.credentialHash ||
    claims.credentialType !== signer.kind || claims.environment !== session.networkScope || claims.origin !== location.origin ||
    claims.publicKey !== publicKey || claims.replaces !== input.replaces ||
    claims.scopes.join(",") !== (input.scopes ?? [profileUpdateScope]).join(",")) {
    throw new Error("The authorization request does not match this wallet and device.");
  }

  let submitted = false;
  try {
    const local = await storeDeviceKey(claims.id, privateKey);
    const possession = await proveDevicePossession(local, claims);
    const proof = await encodedWalletProof(api, signer, walletDelegationMessage(claims)).catch(() => {
      throw new Error("The wallet did not approve this social authorization. Check the wallet and try again.");
    });
    if (walletFingerprint(await readWallet(api)) !== walletFingerprint(wallet)) {
      throw new Error("The connected wallet changed during approval. Try again with the intended wallet.");
    }
    submitted = true;
    const { device } = await requestSocial<{ device: AuthorizedDevice }>("delegations", {
      challengeId: claims.id, ...proof, possession,
    });
    if (input.replaces) await forgetDeviceKey(input.replaces).catch(() => {});
    return device;
  } catch (error) {
    // A lost response can follow a successful database commit. Keep the pending key for recovery on refresh.
    if (!submitted || (error instanceof SocialRequestFailure && error.status >= 400 && error.status < 500)) {
      await forgetDeviceKey(claims.id).catch(() => {});
    }
    throw error;
  }
}
