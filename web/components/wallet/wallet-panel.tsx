"use client";

import { ArrowDownLeft, ArrowUpRight, Copy, FileText, WalletCards } from "lucide-react";
import { toast } from "sonner";
import { PageHeading } from "@/components/shared/page-heading";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { formatAda } from "@/lib/cardano/browser-wallet";
import { networkLabel } from "@/lib/cardano/network";
import { featureFlags } from "@/lib/features";
import { WalletAuthControls, WalletNotices } from "./wallet-auth-controls";
import { useKalkiWallet } from "./wallet-provider";
import { WalletTrigger } from "./wallet-trigger";

const methods = [
  { label: "Passkey", feature: "smartAccounts" },
  { label: "Google", feature: "socialLogin" },
  { label: "Smart account", feature: "smartAccounts" },
] as const;

export function WalletPanel() {
  const state = useKalkiWallet();
  const snapshot = state.connection?.snapshot;
  const reward = snapshot?.rewards[0]?.address;
  const busy = !!state.authStage || !!state.walletStage;
  const status = snapshot ? snapshot.networkId === 0 ? "Connected" : "Wrong network" : "Disconnected";

  async function copyAddress(address: string) {
    try {
      await navigator.clipboard.writeText(address);
      toast.success("Address copied");
    } catch {
      toast.error("Couldn’t copy the address");
    }
  }

  return (
    <>
      <PageHeading title="Wallet" description="Manage your Cardano account and assets.">
        <span className="badge-upcoming">{status}</span>
      </PageHeading>
      <div className="detail-stack">
        <section className="detail-panel">
          <div className="detail-heading">
            <span className="section-icon"><WalletCards size={19} aria-hidden="true" /></span>
            <div><h2>{state.connection?.provider.name ?? "Cardano wallet"}</h2><p>Configured network · {networkLabel(state.scope)}</p></div>
          </div>
          <dl className="detail-list wallet-details">
            <div><dt>Wallet-reported network</dt><dd>{snapshot ? snapshot.networkId === 0 ? "Testnet" : "Mainnet" : "Unavailable"}</dd></div>
            <div><dt>Payment address</dt><dd>{snapshot?.payment.address ?? "Unavailable"}</dd></div>
            {reward && <div><dt>Stake address · wallet reported</dt><dd>{reward}</dd></div>}
            {state.session && <div><dt>Verified {state.session.credentialType} address</dt><dd>{state.session.verifiedAddress}</dd></div>}
            <div><dt>Wallet-reported ADA balance</dt><dd>{state.balance ? formatAda(state.balance.lovelace) + " ADA" : "Unavailable"}</dd></div>
          </dl>
          {snapshot?.networkId === 0 && <p className="detail-note">CIP-30 reports Testnet. It cannot distinguish Preprod, Preview, or a private network.</p>}
          <WalletNotices />
          <WalletAuthControls />
          <div className="action-row">
            {!state.connection && <WalletTrigger />}
            {state.connection && <Button size="sm" variant="outline" disabled={busy} onClick={state.disconnect}>Disconnect wallet</Button>}
            {snapshot?.networkId === 0 && (
              <>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void state.refresh()}>Refresh balance</Button>
                <Button size="sm" variant="outline" onClick={() => void copyAddress(snapshot.payment.address)}><Copy aria-hidden="true" /> Copy receive address</Button>
              </>
            )}
            {state.session && <Button size="sm" variant="outline" disabled={busy} onClick={() => void state.logout()}>Sign out</Button>}
          </div>
          <div className="action-row" aria-label="Future account methods">
            {methods.map(({ label, feature }) => (
              <Button key={label} size="sm" variant="outline" disabled={!featureFlags[feature]}>{label} (upcoming)</Button>
            ))}
          </div>
        </section>
        <section className="detail-panel">
          <h2>Payments</h2>
          <p>Payment actions are upcoming.</p>
          <div className="action-row">
            <Button size="sm" variant="outline" disabled={!featureFlags.payments}><ArrowUpRight aria-hidden="true" /> Send</Button>
            <Button size="sm" variant="outline" disabled={!featureFlags.payments}><ArrowDownLeft aria-hidden="true" /> Receive request</Button>
            <Button size="sm" variant="outline" disabled={!featureFlags.payments}><FileText aria-hidden="true" /> Payment requests</Button>
          </div>
        </section>
        <section className="detail-panel">
          <h2>Native assets</h2>
          {state.balance?.assets.length ? (
            <dl className="detail-list wallet-details">
              {state.balance.assets.map(({ unit, quantity }) => <div key={unit}><dt>{unit}</dt><dd>{quantity.toLocaleString("en-US")}</dd></div>)}
            </dl>
          ) : (
            <EmptyState compact title={state.balance ? "No native assets" : "Assets unavailable"}
              description={state.balance ? "The connected wallet reported no native assets." : "Connect a testnet wallet to view its native assets."} />
          )}
        </section>
        <section className="detail-panel"><h2>Transaction history</h2><EmptyState compact title="History unavailable" description="Confirmed wallet activity will appear here in a later release." /></section>
      </div>
    </>
  );
}
