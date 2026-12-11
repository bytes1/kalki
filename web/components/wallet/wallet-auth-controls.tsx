"use client";

import { Button } from "@/components/ui/button";
import { useKalkiWallet } from "./wallet-provider";
import { featureFlags } from "@/lib/features";

const stages = {
  challenge: "Preparing sign-in…",
  signing: "Waiting for signature…",
  verifying: "Verifying signature…",
  logout: "Signing out…",
};

export function WalletAuthControls() {
  const state = useKalkiWallet();
  const snapshot = state.connection?.snapshot;
  if (!featureFlags.walletAuth || !snapshot || snapshot.networkId !== 0) return null;
  if (state.session && !state.mismatch) return <p className="detail-note">This wallet matches your signed-in account.</p>;

  const stakeAvailable = snapshot.rewards.some((address) => address.credentialHash);
  const paymentAvailable = !!snapshot.payment.credentialHash;
  if (!stakeAvailable && !paymentAvailable) {
    return <p className="detail-note" role="status">This wallet has no supported key address for signing in.</p>;
  }

  const busy = !!state.authStage || !!state.walletStage;
  return (
    <div className="wallet-auth-controls">
      <p>Sign a message to verify your wallet. Signing uses no ADA fees and authorizes no transfers.</p>
      <div className="action-row">
        <Button disabled={busy} onClick={() => void state.signIn(stakeAvailable ? "stake" : "payment")}>
          {state.authStage ? stages[state.authStage] : state.mismatch ? "Sign in with this wallet" : "Sign in to Kalki"}
        </Button>
        {stakeAvailable && paymentAvailable && (
          <Button variant="outline" disabled={busy} onClick={() => void state.signIn("payment")}>Use payment key</Button>
        )}
      </div>
      {stakeAvailable && <p className="detail-note">Uses your stake key by default. A payment key may open a separate Kalki account.</p>}
    </div>
  );
}

export function WalletNotices() {
  const { walletNotice, authNotice, mismatch, connection } = useKalkiWallet();
  return (
    <>
      {connection?.snapshot.networkId === 1 && (
        <p className="wallet-warning" role="alert">Your wallet reports Mainnet. Switch it to your intended Cardano testnet before signing in.</p>
      )}
      {mismatch && (
        <p className="wallet-warning" role="alert">The connected wallet differs from your signed-in account. Sign in explicitly to switch identities.</p>
      )}
      {(walletNotice || authNotice) && (
        <p className="wallet-notice" role="status">{[walletNotice, authNotice].filter(Boolean).join(" ")}</p>
      )}
    </>
  );
}
