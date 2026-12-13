"use client";

import { useEffect, useState } from "react";
import { ShieldCheck, ShieldAlert, ExternalLink, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  preprodAssetExplorer,
  preprodPolicyExplorer,
  preprodTxExplorer,
  type PublicOnchainIdentity,
} from "@/lib/onchain-identity/contracts";
import { requestSocial } from "@/lib/social-signing/client";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function shortHex(value: string) {
  return value.length > 20 ? value.slice(0, 12) + "…" + value.slice(-8) : value;
}

export function OnchainIdentityBadge({
  handle,
  initial,
}: {
  handle: string;
  initial?: PublicOnchainIdentity | null;
}) {
  const [identity, setIdentity] = useState<PublicOnchainIdentity | null | undefined>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (initial !== undefined) return;
    let alive = true;
    void requestSocial<{ identity: PublicOnchainIdentity | null }>(
      "profiles/" + encodeURIComponent(handle) + "/identity",
    ).then(({ identity: loaded }) => {
      if (alive) setIdentity(loaded);
    }).catch(() => {
      if (alive) setIdentity(null);
    });
    return () => { alive = false; };
  }, [handle, initial]);

  async function verifyNow() {
    setBusy(true);
    setError("");
    try {
      const { identity: fresh } = await requestSocial<{ identity: PublicOnchainIdentity | null }>(
        "profiles/" + encodeURIComponent(handle) + "/identity",
        {},
      );
      setIdentity(fresh);
      setExpanded(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not verify on-chain identity right now.");
    } finally {
      setBusy(false);
    }
  }

  if (!identity) return null;

  const statusLabel = identity.badgeVerified
    ? "Cardano Preprod On-Chain Identity"
    : identity.ownershipState === "transferred"
      ? "On-chain NFT transferred (ownership unverified)"
      : identity.status === "pending" || identity.status === "submission_uncertain"
        ? "On-chain identity pending confirmation"
        : "On-chain identity unverified / stale";

  return (
    <section className="detail-panel detail-stack" aria-label="Cardano on-chain identity">
      <div className="action-row">
        {identity.badgeVerified ? (
          <span className="badge-upcoming inline-flex items-center gap-1" role="status">
            <ShieldCheck size={14} aria-hidden="true" /> {statusLabel}
          </span>
        ) : (
          <span className="badge-upcoming inline-flex items-center gap-1" role="status">
            <ShieldAlert size={14} aria-hidden="true" /> {statusLabel}
          </span>
        )}
        <span className="detail-note">Cardano Preprod (Testnet) · v{identity.metadataVersion}</span>
      </div>
      <p className="detail-note">
        {identity.badgeVerified
          ? "Independently verified CIP-68 asset ownership on Cardano Preprod. This proves on-chain NFT ownership, not human identity verification."
          : identity.ownershipState === "transferred"
            ? "The label-222 user NFT is no longer held by the registered owner payment credential. The verified badge is hidden and the social account was not transferred."
            : "Current on-chain ownership could not be confirmed on Cardano Preprod."}
      </p>
      <div className="action-row">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void verifyNow()}>
          <RefreshCw size={14} aria-hidden="true" /> {busy ? "Verifying…" : "Verify On-Chain Identity"}
        </Button>
        <Button type="button" size="sm" variant="ghost" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? "Hide NFT details" : "NFT details"}
        </Button>
      </div>
      {expanded && (
        <dl className="detail-list wallet-details break-all">
          <div><dt>Network</dt><dd>Cardano Preprod (Testnet)</dd></div>
          <div>
            <dt>Policy ID</dt>
            <dd>
              <a className="underline inline-flex items-center gap-1" href={preprodPolicyExplorer(identity.policyId)} target="_blank" rel="noreferrer">
                {identity.policyId} <ExternalLink size={12} aria-hidden="true" />
              </a>
            </dd>
          </div>
          <div>
            <dt>User NFT (CIP-68 label 222)</dt>
            <dd>
              <a className="underline inline-flex items-center gap-1" href={preprodAssetExplorer(identity.userAssetUnit)} target="_blank" rel="noreferrer">
                {shortHex(identity.userAssetUnit)} <ExternalLink size={12} aria-hidden="true" />
              </a>
              <span className="block text-xs">{identity.userAssetUnit}</span>
            </dd>
          </div>
          <div>
            <dt>Reference NFT (CIP-68 label 100)</dt>
            <dd>
              <a className="underline inline-flex items-center gap-1" href={preprodAssetExplorer(identity.referenceAssetUnit)} target="_blank" rel="noreferrer">
                {shortHex(identity.referenceAssetUnit)} <ExternalLink size={12} aria-hidden="true" />
              </a>
              <span className="block text-xs">{identity.referenceAssetUnit}</span>
            </dd>
          </div>
          <div>
            <dt>Mint transaction</dt>
            <dd>
              <a className="underline inline-flex items-center gap-1" href={preprodTxExplorer(identity.mintTransactionHash)} target="_blank" rel="noreferrer">
                {identity.mintTransactionHash} <ExternalLink size={12} aria-hidden="true" />
              </a>
            </dd>
          </div>
          <div>
            <dt>Verified timestamp</dt>
            <dd>
              {identity.verifiedAt
                ? <time dateTime={identity.verifiedAt}>{dateFormat.format(new Date(identity.verifiedAt))}</time>
                : "Not yet verified"}
            </dd>
          </div>
          {identity.ownershipCheckedAt && (
            <div>
              <dt>Last ownership check</dt>
              <dd><time dateTime={identity.ownershipCheckedAt}>{dateFormat.format(new Date(identity.ownershipCheckedAt))}</time></dd>
            </div>
          )}
        </dl>
      )}
      {error && <p role="alert" className="wallet-notice">{error}</p>}
    </section>
  );
}
