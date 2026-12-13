"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { usePublicationAccount } from "@/components/social/publication-account";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import {
  preprodAssetExplorer,
  preprodPolicyExplorer,
  preprodTxExplorer,
  type OnchainConfigView,
  type OnchainProfileView,
} from "@/lib/onchain-identity/contracts";
import { requestSocial } from "@/lib/social-signing/client";
import { useKalkiWallet } from "./wallet-provider";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function WalletIdentityPanel() {
  const wallet = useKalkiWallet();
  const { accountKey, profile } = usePublicationAccount();
  const [config, setConfig] = useState<OnchainConfigView | null>(null);
  const [registration, setRegistration] = useState<OnchainProfileView | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!accountKey || !profile) return;
    let alive = true;
    void Promise.all([
      requestSocial<OnchainConfigView>("onchain-profile/config"),
      requestSocial<{ registration: OnchainProfileView | null }>("onchain-profile"),
    ]).then(([cfg, own]) => {
      if (alive) {
        setConfig(cfg);
        setRegistration(own.registration);
      }
    }).catch(() => {
      if (alive) setRegistration(null);
    });
    return () => { alive = false; };
  }, [accountKey, profile]);

  async function refreshVerification() {
    setBusy(true);
    setError("");
    try {
      const { registration: fresh } = await requestSocial<{ registration: OnchainProfileView | null }>(
        "onchain-profile/reconcile",
        {},
      );
      setRegistration(fresh);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not verify on-chain identity.");
    } finally {
      setBusy(false);
    }
  }

  const walletHoldsUserNft = Boolean(
    registration &&
    wallet.balance?.assets.some(
      ({ unit, quantity }) => unit.replace(".", "") === registration.userAssetUnit && quantity >= 1n,
    ),
  );

  return (
    <section className="detail-panel detail-stack" aria-labelledby="wallet-identity-heading">
      <div className="profile-section-heading">
        <h2 id="wallet-identity-heading">Identity &amp; Collectibles</h2>
        <span className="badge-upcoming">Cardano Preprod (Testnet)</span>
      </div>
      {!accountKey || !profile ? (
        <EmptyState
          compact
          title="No on-chain profile NFTs"
          description="Sign in and create a Kalki profile to optionally mint a CIP-68 on-chain identity on Cardano Preprod."
        />
      ) : registration === undefined ? (
        <p role="status">Loading on-chain identity…</p>
      ) : registration === null ? (
        <div className="detail-stack">
          <EmptyState
            compact
            title="No CIP-68 profile NFT minted"
            description="Minting is optional. Ordinary social use stays gasless; visit Profile to mint a CIP-68 Preprod identity NFT."
          />
          <div className="action-row">
            <Button size="sm" variant="outline" asChild><Link href="/profile">Open Profile identity settings</Link></Button>
          </div>
        </div>
      ) : (
        <div className="detail-stack">
          <div className="action-row">
            <span className="badge-upcoming inline-flex items-center gap-1" role="status">
              {registration.badgeVerified
                ? <ShieldCheck size={14} aria-hidden="true" />
                : <ShieldAlert size={14} aria-hidden="true" />}
              {registration.badgeVerified ? "Verified CIP-68 Identity" : "Ownership unverified / pending"}
            </span>
            <span className="detail-note">Metadata v{registration.metadataVersion}</span>
          </div>
          <dl className="detail-list wallet-details break-all">
            <div>
              <dt>Policy ID</dt>
              <dd>
                <a className="underline inline-flex items-center gap-1" href={preprodPolicyExplorer(registration.policyId)} target="_blank" rel="noreferrer">
                  {registration.policyId} <ExternalLink size={12} aria-hidden="true" />
                </a>
              </dd>
            </div>
            <div>
              <dt>User NFT (label 222)</dt>
              <dd>
                <a className="underline inline-flex items-center gap-1" href={preprodAssetExplorer(registration.userAssetUnit)} target="_blank" rel="noreferrer">
                  {registration.userAssetUnit} <ExternalLink size={12} aria-hidden="true" />
                </a>
              </dd>
            </div>
            <div>
              <dt>Reference NFT (label 100)</dt>
              <dd>
                <a className="underline inline-flex items-center gap-1" href={preprodAssetExplorer(registration.referenceAssetUnit)} target="_blank" rel="noreferrer">
                  {registration.referenceAssetUnit} <ExternalLink size={12} aria-hidden="true" />
                </a>
              </dd>
            </div>
            <div>
              <dt>Mint transaction</dt>
              <dd>
                <a className="underline inline-flex items-center gap-1" href={preprodTxExplorer(registration.mintTransactionHash)} target="_blank" rel="noreferrer">
                  {registration.mintTransactionHash} <ExternalLink size={12} aria-hidden="true" />
                </a>
              </dd>
            </div>
            {wallet.balance && (
              <div>
                <dt>Connected wallet balance check</dt>
                <dd>{walletHoldsUserNft ? "Label-222 user NFT present in connected wallet" : "Label-222 user NFT not reported in connected wallet"}</dd>
              </div>
            )}
            {registration.verifiedAt && (
              <div>
                <dt>Last verified</dt>
                <dd><time dateTime={registration.verifiedAt}>{dateFormat.format(new Date(registration.verifiedAt))}</time></dd>
              </div>
            )}
          </dl>
          <p className="detail-note">
            Verifies Cardano Preprod on-chain asset ownership only, not human identity verification. Collectible
            publications are not yet enabled in this milestone.
          </p>
          <div className="action-row">
            <Button size="sm" variant="outline" disabled={!config?.enabled || busy} onClick={() => void refreshVerification()}>
              <RefreshCw size={14} aria-hidden="true" /> {busy ? "Verifying…" : "Verify On-Chain Identity"}
            </Button>
            <Button size="sm" variant="outline" asChild><Link href="/profile">Manage on Profile</Link></Button>
          </div>
          {error && <p role="alert" className="wallet-notice">{error}</p>}
        </div>
      )}
    </section>
  );
}
