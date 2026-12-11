import type { Metadata } from "next";
import { ArrowDownLeft, ArrowUpRight, FileText, WalletCards } from "lucide-react";
import { PageHeading } from "@/components/shared/page-heading";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { featureFlags, publicTestnet } from "@/lib/features";

export const metadata: Metadata = { title: "Wallet" };

const methods = [
  { label: "Passkey", feature: "smartAccounts" },
  { label: "Google", feature: "socialLogin" },
  { label: "Smart account", feature: "smartAccounts" },
] as const;

export default function Wallet() {
  return (
    <>
      <PageHeading title="Wallet" description="Manage your Cardano account and assets."><span className="badge-upcoming">Disconnected</span></PageHeading>
      <div className="detail-stack">
        <section className="detail-panel">
          <div className="detail-heading"><span className="section-icon"><WalletCards size={19} aria-hidden="true" /></span><div><h2>Cardano wallet</h2><p>Planned public testnet: {publicTestnet}</p></div></div>
          <dl className="detail-list">
            <div><dt>Wallet address</dt><dd>Unavailable</dd></div>
            <div><dt>Portfolio balance</dt><dd>Unavailable</dd></div>
          </dl>
          <Button disabled={!featureFlags.walletAuth}>Connect Cardano wallet</Button>
          <p className="detail-note">Wallet connection is upcoming.</p>
          <div className="action-row" aria-label="Future account methods">
            {methods.map(({ label, feature }) => <Button key={label} size="sm" variant="outline" disabled={!featureFlags[feature]}>{label} (upcoming)</Button>)}
          </div>
        </section>
        <section className="detail-panel">
          <h2>Payments</h2>
          <p>Payment actions become available after wallet support.</p>
          <div className="action-row">
            <Button size="sm" variant="outline" disabled={!featureFlags.payments}><ArrowUpRight aria-hidden="true" /> Send</Button>
            <Button size="sm" variant="outline" disabled={!featureFlags.payments}><ArrowDownLeft aria-hidden="true" /> Receive</Button>
            <Button size="sm" variant="outline" disabled={!featureFlags.payments}><FileText aria-hidden="true" /> Payment requests</Button>
          </div>
        </section>
        <section className="detail-panel"><h2>Assets</h2><EmptyState compact title="Assets unavailable" description="Connect a wallet once the integration is available to view its assets." /></section>
        <section className="detail-panel"><h2>Transaction history</h2><EmptyState compact title="History unavailable" description="Confirmed wallet activity will appear here." /></section>
      </div>
    </>
  );
}
