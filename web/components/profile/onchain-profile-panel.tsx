"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, RefreshCw, ShieldCheck, ShieldAlert, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useKalkiWallet } from "@/components/wallet/wallet-provider";
import { formatAda, walletErrorCode } from "@/lib/cardano/browser-wallet";
import {
  selectMintInputs,
  selectUpdateInputs,
  signAndSubmitMetadataUpdate,
  signAndSubmitMint,
  signChallengeForAction,
  type WalletCollateralApi,
} from "@/lib/onchain-identity/browser";
import {
  preprodAssetExplorer,
  preprodPolicyExplorer,
  preprodTxExplorer,
  type OnchainConfigView,
  type OnchainProfileStatus,
  type OnchainProfileView,
  type OnchainUpdateView,
} from "@/lib/onchain-identity/contracts";
import { requestSocial } from "@/lib/social-signing/client";
import type { PublicProfile } from "@/lib/social-signing/contracts";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const statusLabels: Record<OnchainProfileStatus, string> = {
  awaiting_approval: "Awaiting wallet approval",
  submission_uncertain: "Submission uncertain — reconcile transaction",
  pending: "Pending Preprod confirmation",
  confirmed: "Verified on Cardano Preprod",
  ownership_unverified: "Ownership unverified",
  failed: "Failed",
};

function lovelaceText(value: string) {
  return formatAda(BigInt(value)) + " ADA (" + value + " lovelace)";
}

export function OnchainProfilePanel({ profile }: { profile: PublicProfile }) {
  const wallet = useKalkiWallet();
  const [config, setConfig] = useState<OnchainConfigView | null>(null);
  const [registration, setRegistration] = useState<OnchainProfileView | null | undefined>(undefined);
  const [pendingUpdateDraft, setPendingUpdateDraft] = useState<{ update: OnchainUpdateView; unsigned: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const lock = useRef(false);

  const connected = wallet.mismatch ? null : wallet.connection;
  const walletReady = Boolean(connected && connected.snapshot.networkId === 0);

  const refreshState = useCallback(async () => {
    const [cfg, own] = await Promise.all([
      requestSocial<OnchainConfigView>("onchain-profile/config"),
      requestSocial<{ registration: OnchainProfileView | null }>("onchain-profile"),
    ]);
    setConfig(cfg);
    setRegistration(own.registration);
  }, []);

  useEffect(() => {
    let alive = true;
    void Promise.all([
      requestSocial<OnchainConfigView>("onchain-profile/config"),
      requestSocial<{ registration: OnchainProfileView | null }>("onchain-profile"),
    ]).then(([cfg, own]) => {
      if (alive) {
        setConfig(cfg);
        setRegistration(own.registration);
      }
    }).catch((cause: unknown) => {
      if (alive) {
        setRegistration(null);
        setError(cause instanceof Error ? cause.message : "Could not load on-chain identity status.");
      }
    });
    return () => { alive = false; };
  }, [profile.updatedAt]);

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (cause) {
      const code = walletErrorCode(cause);
      setError(
        code === 2 || code === 3
          ? "The wallet declined the request. Review the stored status before trying again."
          : cause instanceof Error
            ? cause.message
            : "Could not complete the Cardano Preprod request.",
      );
      await refreshState().catch(() => {});
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function prepareMint() {
    if (!connected || !walletReady) return;
    void run(async () => {
      const api = connected.api as WalletCollateralApi;
      const ownerAddress = connected.snapshot.payment.address;
      const selected = await selectMintInputs(api, ownerAddress);
      const { challenge } = await requestSocial<{
        challenge: { id: string; identityAddress: string; ownerAddress: string; message: string };
      }>("onchain-profile/challenge", { action: "mint", ownerAddress });
      const proofs = await signChallengeForAction(api, challenge);
      const prepared = await requestSocial<{ registration: OnchainProfileView; unsigned: string }>(
        "onchain-profile/mint",
        {
          challengeId: challenge.id,
          ...proofs,
          seed: selected.seed,
          inputs: selected.inputs,
          collateral: selected.collateral,
        },
      );
      setRegistration(prepared.registration);
      setMessage("CIP-68 mint transaction prepared and evaluated. Review fees and locked ADA, then confirm in your wallet.");
    });
  }

  function confirmMint() {
    if (!connected || !walletReady || !registration) return;
    void run(async () => {
      const api = connected.api as WalletCollateralApi;
      const result = await signAndSubmitMint(api, registration.mintTransactionHash, (next) => setRegistration(next));
      setRegistration(result.registration);
      setMessage("Mint transaction submitted to Cardano Preprod. Use Refresh verification to track confirmations.");
    });
  }

  function cancelMint() {
    void run(async () => {
      await requestSocial("onchain-profile/mint/cancel", {});
      setRegistration(null);
      setMessage("Unconfirmed mint draft cancelled.");
    });
  }

  function reconcile() {
    void run(async () => {
      const result = await requestSocial<{ registration: OnchainProfileView | null; failedTransactionHash?: string }>(
        "onchain-profile/reconcile",
        {},
      );
      setRegistration(result.registration);
      if (result.failedTransactionHash) {
        setMessage("The previous mint transaction expired without confirmation on Preprod. You may prepare a new mint.");
      } else {
        setMessage("On-chain identity status refreshed from Cardano Preprod.");
      }
    });
  }

  function prepareMetadataSync() {
    if (!connected || !walletReady || !registration) return;
    void run(async () => {
      const api = connected.api as WalletCollateralApi;
      const ownerAddress = connected.snapshot.payment.address;
      const selected = await selectUpdateInputs(api, ownerAddress, registration.userAssetUnit);
      const { challenge } = await requestSocial<{
        challenge: { id: string; identityAddress: string; ownerAddress: string; message: string };
      }>("onchain-profile/challenge", { action: "update", ownerAddress });
      const proofs = await signChallengeForAction(api, challenge);
      const prepared = await requestSocial<{
        registration: OnchainProfileView;
        update: OnchainUpdateView;
        unsigned: string;
      }>("onchain-profile/updates", {
        challengeId: challenge.id,
        ...proofs,
        inputs: selected.inputs,
        collateral: selected.collateral,
      });
      setRegistration(prepared.registration);
      setPendingUpdateDraft({ update: prepared.update, unsigned: prepared.unsigned });
      setMessage("Metadata update prepared and evaluated. Review fees and confirm in your wallet.");
    });
  }

  function confirmMetadataSync() {
    if (!connected || !walletReady || !pendingUpdateDraft) return;
    void run(async () => {
      const api = connected.api as WalletCollateralApi;
      const result = await signAndSubmitMetadataUpdate(
        api,
        pendingUpdateDraft.update,
        pendingUpdateDraft.unsigned,
        (next) => setRegistration(next),
      );
      setRegistration(result.registration);
      setPendingUpdateDraft(null);
      setMessage("Metadata update submitted to Cardano Preprod. Refresh verification after confirmation.");
    });
  }

  function cancelMetadataSync(updateId: string) {
    void run(async () => {
      await requestSocial(`onchain-profile/updates/${updateId}/cancel`, {});
      setPendingUpdateDraft(null);
      await refreshState();
      setMessage("Metadata update draft cancelled.");
    });
  }

  const activeUpdate = pendingUpdateDraft?.update ?? registration?.pendingUpdate ?? null;

  return (
    <section className="detail-panel detail-stack" aria-labelledby="onchain-identity-heading">
      <div className="profile-section-heading">
        <h2 id="onchain-identity-heading">On-Chain Profile Identity (CIP-68)</h2>
        <span className="badge-upcoming">Cardano Preprod (Testnet)</span>
      </div>
      <p>
        Optionally mint a CIP-68 NFT pair for <strong>@{profile.handle}</strong> on Cardano Preprod.
        A <strong>label-100 reference NFT</strong> is locked at the Kalki metadata validator with your public profile
        metadata, and a transferable <strong>label-222 user NFT</strong> is sent to your wallet.
      </p>
      <p className="detail-note">
        Ordinary Kalki profile editing remains gasless in Neon. On-chain metadata is public and historical values may
        remain permanently visible on Cardano. Transferring the user NFT removes the verified badge and does not
        transfer your Kalki social account. This badge verifies on-chain asset ownership, not human identity verification.
      </p>

      {config && !config.enabled && (
        <p className="wallet-notice" role="status">
          {!config.blueprintReady
            ? "Compiled CIP-68 validator blueprint is missing. Build the Aiken contracts in on-chain/ first."
            : "Preprod blockchain provider is not configured on the server. Social profiles remain fully functional without on-chain minting."}
        </p>
      )}

      {!connected && (
        <div className="action-row">
          <Button variant="outline" size="sm" disabled={busy} onClick={(e) => wallet.showWallet(e.currentTarget)}>
            {wallet.mismatch ? "Review connected wallet" : "Connect Preprod wallet"}
          </Button>
        </div>
      )}

      {registration === undefined && <p role="status">Loading on-chain identity status…</p>}

      {registration === null && (
        <div className="detail-stack">
          <p className="detail-note">
            Minting requires a funded Cardano Preprod wallet with a pure-ADA collateral UTxO (at least 2 ADA; 5 ADA
            recommended). Kalki never creates collateral transactions automatically and never uses social keys to sign
            blockchain transactions.
          </p>
          <div className="action-row">
            <Button
              type="button"
              disabled={!config?.enabled || !walletReady || busy}
              onClick={prepareMint}
            >
              <Sparkles size={15} aria-hidden="true" /> {busy ? "Preparing mint…" : "Mint On-Chain Profile"}
            </Button>
          </div>
        </div>
      )}

      {registration && (
        <div className="detail-stack">
          <div className="action-row">
            <span className="badge-upcoming inline-flex items-center gap-1" role="status">
              {registration.badgeVerified
                ? <ShieldCheck size={14} aria-hidden="true" />
                : <ShieldAlert size={14} aria-hidden="true" />}
              {statusLabels[registration.status]}
            </span>
            <span className="detail-note">
              Metadata v{registration.metadataVersion} · Confirmations {registration.confirmations} / {registration.requiredConfirmations}
            </span>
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
            <div><dt>Metadata validator address</dt><dd>{registration.metadataScriptAddress}</dd></div>
            <div><dt>Estimated network fee</dt><dd>{lovelaceText(registration.mintFee)}</dd></div>
            <div><dt>Locked ADA at metadata validator</dt><dd>{lovelaceText(registration.lockedLovelace)}</dd></div>
            <div><dt>Min ADA with user NFT</dt><dd>{lovelaceText(registration.userOutputLovelace)}</dd></div>
            <div>
              <dt>Mint transaction</dt>
              <dd>
                <a className="underline inline-flex items-center gap-1" href={preprodTxExplorer(registration.mintTransactionHash)} target="_blank" rel="noreferrer">
                  {registration.mintTransactionHash} <ExternalLink size={12} aria-hidden="true" />
                </a>
              </dd>
            </div>
            {registration.verifiedAt && (
              <div>
                <dt>Last verified</dt>
                <dd><time dateTime={registration.verifiedAt}>{dateFormat.format(new Date(registration.verifiedAt))}</time></dd>
              </div>
            )}
          </dl>

          {registration.ownershipState === "transferred" && (
            <p className="wallet-notice" role="status">
              Your label-222 user NFT is no longer held by your registered Preprod payment key. Your public verified badge
              has been removed; your Kalki social account remains yours.
            </p>
          )}

          <div className="action-row">
            {registration.status === "awaiting_approval" && (
              <>
                <Button type="button" disabled={!walletReady || busy} onClick={confirmMint}>
                  {busy ? "Signing…" : "Confirm mint in wallet"}
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={cancelMint}>
                  Cancel mint draft
                </Button>
              </>
            )}
            {registration.status !== "awaiting_approval" && (
              <Button type="button" variant="outline" size="sm" disabled={!config?.enabled || busy} onClick={reconcile}>
                <RefreshCw size={14} aria-hidden="true" /> Refresh verification
              </Button>
            )}
            {(registration.status === "confirmed" || registration.status === "ownership_unverified") && !activeUpdate && (
              <Button
                type="button"
                variant={registration.needsSync ? "default" : "outline"}
                size="sm"
                disabled={!config?.enabled || !walletReady || busy || registration.ownershipState === "transferred"}
                onClick={prepareMetadataSync}
              >
                {registration.needsSync ? "Sync On-Chain Metadata (changes pending)" : "Sync On-Chain Metadata"}
              </Button>
            )}
          </div>

          {activeUpdate && (
            <div className="detail-panel detail-stack" aria-label="On-chain metadata update">
              <h3>On-chain metadata update · v{activeUpdate.targetVersion}</h3>
              <dl className="detail-list wallet-details break-all">
                <div><dt>Status</dt><dd role="status">{activeUpdate.status}</dd></div>
                <div><dt>Network fee</dt><dd>{lovelaceText(activeUpdate.fee)}</dd></div>
                <div><dt>Locked ADA at validator</dt><dd>{lovelaceText(activeUpdate.lockedLovelace)}</dd></div>
                <div>
                  <dt>Update transaction</dt>
                  <dd>
                    <a className="underline inline-flex items-center gap-1" href={preprodTxExplorer(activeUpdate.txHash)} target="_blank" rel="noreferrer">
                      {activeUpdate.txHash} <ExternalLink size={12} aria-hidden="true" />
                    </a>
                  </dd>
                </div>
              </dl>
              <div className="action-row">
                {activeUpdate.status === "awaiting_approval" && pendingUpdateDraft?.update.id === activeUpdate.id && (
                  <Button type="button" size="sm" disabled={!walletReady || busy} onClick={confirmMetadataSync}>
                    Confirm metadata update in wallet
                  </Button>
                )}
                {activeUpdate.status === "awaiting_approval" && (
                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => cancelMetadataSync(activeUpdate.id)}>
                    Cancel update draft
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {error && <p role="alert" className="wallet-notice">{error}</p>}
      {message && <p role="status" className="wallet-notice">{message}</p>}
    </section>
  );
}
