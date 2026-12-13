"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, RefreshCw, ShieldCheck, UploadCloud } from "lucide-react";
import { PageHeading } from "@/components/shared/page-heading";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useKalkiWallet } from "@/components/wallet/wallet-provider";
import { formatAda, walletErrorCode } from "@/lib/cardano/browser-wallet";
import {
  selectOperatorFundingInputs,
  signAnchorChallenge,
  signAndSubmitAnchorBatch,
} from "@/lib/anchors/browser";
import { anchorExplorer, type AnchorBatchSummary } from "@/lib/anchors/contracts";
import { verifyMerkleProof } from "@/lib/anchors/merkle";
import { requestSocial } from "@/lib/social-signing/client";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

type OperatorStatus = {
  authorized: boolean;
  providerReady: boolean;
  operatorConfigured: boolean;
  maxBatchSize: number;
  metadataLabel: number;
  unanchoredCount: number | null;
  activeBatch: AnchorBatchSummary | null;
};

type VerifyProofResult = {
  mathValid: boolean;
  canonicalMatchesEventId: boolean | null;
  computedLeafHash: string | null;
  computedRoot: string | null;
  onchainVerified: boolean;
  batchStatus: string | null;
  transactionHash: string | null;
  error: string | null;
};

export function ProofsExplorer({ initialBatches }: { initialBatches: AnchorBatchSummary[] }) {
  const wallet = useKalkiWallet();
  const [batches, setBatches] = useState<AnchorBatchSummary[]>(initialBatches);
  const [operator, setOperator] = useState<OperatorStatus | null>(null);
  const [proofText, setProofText] = useState("");
  const [proofResult, setProofResult] = useState<VerifyProofResult | null>(null);
  const [localMath, setLocalMath] = useState<{ valid: boolean; error: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const connected = wallet.mismatch ? null : wallet.connection;
  const walletReady = Boolean(connected && connected.snapshot.networkId === 0);

  async function refreshAll() {
    const [listRes, opRes] = await Promise.all([
      requestSocial<{ batches: AnchorBatchSummary[] }>("anchors"),
      requestSocial<OperatorStatus>("admin/anchors/status"),
    ]);
    setBatches(listRes.batches);
    setOperator(opRes);
  }

  useEffect(() => {
    let alive = true;
    void Promise.all([
      requestSocial<{ batches: AnchorBatchSummary[] }>("anchors"),
      requestSocial<OperatorStatus>("admin/anchors/status"),
    ]).then(([listRes, opRes]) => {
      if (alive) {
        setBatches(listRes.batches);
        setOperator(opRes);
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, [wallet.session?.verifiedAddress]);

  async function runOperator(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (cause) {
      const code = walletErrorCode(cause);
      setError(
        code === 2 || code === 3
          ? "The wallet declined the anchor signature or transaction."
          : cause instanceof Error
            ? cause.message
            : "Could not complete anchor action.",
      );
      await refreshAll().catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  function handlePrepareAndBind() {
    if (!connected || !walletReady) return;
    void runOperator(async () => {
      const signerAddress = connected.snapshot.payment.address;
      const inputs = await selectOperatorFundingInputs(connected.api, signerAddress);
      const { batch, message } = await requestSocial<{ batch: AnchorBatchSummary; message: string }>(
        "admin/anchors/prepare",
        { signerAddress },
      );
      const proof = await signAnchorChallenge(connected.api, signerAddress, message);
      const bound = await requestSocial<{ batch: AnchorBatchSummary; unsigned: string }>(
        `admin/anchors/${batch.id}/bind`,
        { proof, inputs },
      );
      setOperator((prev) => (prev ? { ...prev, activeBatch: bound.batch } : prev));
      setNotice("Batch prepared and anchor transaction built. Review Merkle root and fee, then approve in wallet.");
      const submitted = await signAndSubmitAnchorBatch(connected.api, bound.batch, bound.unsigned, (progress) => {
        setOperator((prev) => (prev ? { ...prev, activeBatch: progress } : prev));
      });
      setOperator((prev) => (prev ? { ...prev, activeBatch: submitted.batch } : prev));
      setNotice("Anchor transaction submitted to Cardano Preprod. Reconcile to track block confirmations.");
      await refreshAll();
    });
  }

  function handleReconcile(batchId: string) {
    void runOperator(async () => {
      const { batch } = await requestSocial<{ batch: AnchorBatchSummary }>(`admin/anchors/${batchId}/reconcile`, {});
      setNotice(`Batch ${batch.id} reconciled: ${batch.status} (${batch.confirmations} / ${batch.requiredConfirmations} confirmations).`);
      await refreshAll();
    });
  }

  function handleCancel(batchId: string) {
    void runOperator(async () => {
      await requestSocial(`admin/anchors/${batchId}/cancel`, {});
      setNotice("Prepared anchor batch cancelled; events returned to unanchored queue.");
      await refreshAll();
    });
  }

  async function verifyProofJson() {
    setError("");
    setProofResult(null);
    setLocalMath(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(proofText);
    } catch {
      setLocalMath({ valid: false, error: "Invalid JSON payload." });
      return;
    }
    const local = verifyMerkleProof(parsed);
    setLocalMath({ valid: local.valid, error: local.error });
    if (!local.valid) return;
    setBusy(true);
    try {
      const server = await requestSocial<VerifyProofResult>("anchors/verify-proof", parsed as object);
      setProofResult(server);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not check proof against Cardano Preprod.");
    } finally {
      setBusy(false);
    }
  }

  const active = operator?.activeBatch ?? null;

  return (
    <>
      <PageHeading title="Event Anchors & Proofs" description="Cardano Preprod (Testnet) SHA-256 Merkle commitments for signed social activity." />
      <div className="detail-stack">
        {operator?.authorized && (
          <section className="detail-panel detail-stack" aria-labelledby="operator-anchoring">
            <div className="profile-section-heading">
              <h2 id="operator-anchoring">Operator Anchoring</h2>
              <span className="badge-upcoming">Authorized Operator</span>
            </div>
            <p className="detail-note">
              Metadata label {operator.metadataLabel} · Max batch size {operator.maxBatchSize} · Eligible unanchored events:{" "}
              <strong>{operator.unanchoredCount ?? 0}</strong>. Kalki selects accepted public events and submits commitments
              through the operator wallet; Cardano provides independent transaction inclusion.
            </p>
            {!operator.providerReady && (
              <p className="wallet-notice" role="status">
                Server Preprod provider is unconfigured. Configure BLOCKFROST_PROJECT_ID to bind and verify anchor transactions.
              </p>
            )}
            {active ? (
              <div className="detail-stack">
                <dl className="detail-list wallet-details break-all">
                  <div><dt>Active batch</dt><dd>{active.id}</dd></div>
                  <div><dt>Status</dt><dd role="status">{active.status} ({active.confirmations} / {active.requiredConfirmations})</dd></div>
                  <div><dt>Event count</dt><dd>{active.eventCount}</dd></div>
                  <div><dt>Merkle root</dt><dd>{active.merkleRoot}</dd></div>
                  {active.fee && <div><dt>Fee</dt><dd>{formatAda(BigInt(active.fee))} ADA</dd></div>}
                  {active.anchorTransactionHash && (
                    <div>
                      <dt>Transaction hash</dt>
                      <dd>
                        <a className="underline inline-flex items-center gap-1" href={anchorExplorer(active.anchorTransactionHash)} target="_blank" rel="noreferrer">
                          {active.anchorTransactionHash} <ExternalLink size={12} aria-hidden="true" />
                        </a>
                      </dd>
                    </div>
                  )}
                </dl>
                <div className="action-row">
                  <Button type="button" size="sm" variant="outline" disabled={busy || !operator.providerReady} onClick={() => handleReconcile(active.id)}>
                    <RefreshCw size={14} aria-hidden="true" /> Reconcile batch
                  </Button>
                  {(active.status === "prepared" || active.status === "awaiting_approval") && (
                    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => handleCancel(active.id)}>
                      Cancel batch
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <div className="action-row">
                <Button
                  type="button"
                  disabled={busy || !walletReady || !operator.providerReady || !operator.unanchoredCount}
                  onClick={handlePrepareAndBind}
                >
                  <UploadCloud size={15} aria-hidden="true" /> {busy ? "Anchoring…" : "Prepare & Anchor Batch"}
                </Button>
                {!connected && (
                  <Button type="button" variant="outline" size="sm" onClick={(e) => wallet.showWallet(e.currentTarget)}>
                    Connect operator wallet
                  </Button>
                )}
              </div>
            )}
          </section>
        )}

        <section className="detail-panel detail-stack" aria-labelledby="verify-proof-heading">
          <h2 id="verify-proof-heading">Verify Proof JSON</h2>
          <p className="detail-note">
            Paste exported Kalki Merkle inclusion proof JSON. Mathematical SHA-256 verification runs locally in your
            browser; blockchain inclusion is checked against Cardano Preprod.
          </p>
          <Textarea
            aria-label="Merkle proof JSON"
            rows={5}
            value={proofText}
            onChange={(e) => setProofText(e.target.value)}
            placeholder='{"protocolVersion":1,"eventId":"...","batchId":"...","leafIndex":0,"eventCount":1,"leafHash":"...","merkleRoot":"...","siblings":[]}'
          />
          <div className="action-row">
            <Button type="button" size="sm" disabled={busy || !proofText.trim()} onClick={() => void verifyProofJson()}>
              <ShieldCheck size={14} aria-hidden="true" /> Verify proof
            </Button>
          </div>
          {localMath && (
            <p role="status" className="wallet-notice">
              Local browser SHA-256 verification: {localMath.valid ? "Valid" : `Invalid — ${localMath.error}`}
            </p>
          )}
          {proofResult && (
            <dl className="detail-list wallet-details break-all">
              <div><dt>On-chain inclusion</dt><dd>{proofResult.onchainVerified ? "Confirmed on Cardano Preprod" : "Not confirmed on-chain"}</dd></div>
              <div><dt>Batch status</dt><dd>{proofResult.batchStatus ?? "Unknown"}</dd></div>
              {proofResult.transactionHash && (
                <div>
                  <dt>Transaction</dt>
                  <dd>
                    <a className="underline inline-flex items-center gap-1" href={anchorExplorer(proofResult.transactionHash)} target="_blank" rel="noreferrer">
                      {proofResult.transactionHash} <ExternalLink size={12} aria-hidden="true" />
                    </a>
                  </dd>
                </div>
              )}
              {proofResult.error && <div><dt>Note</dt><dd>{proofResult.error}</dd></div>}
            </dl>
          )}
        </section>

        <section className="detail-panel detail-stack" aria-labelledby="batches-heading">
          <div className="profile-section-heading">
            <h2 id="batches-heading">Anchor batches</h2>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void runOperator(refreshAll)}>
              <RefreshCw size={14} aria-hidden="true" /> Refresh
            </Button>
          </div>
          {batches.length === 0 ? (
            <EmptyState
              compact
              title="No anchor batches yet"
              description="Submitted and confirmed Cardano Preprod Merkle batches will appear here."
            />
          ) : (
            <div className="detail-stack">
              {batches.map((batch) => (
                <article key={batch.id} className="detail-panel detail-stack">
                  <div className="profile-section-heading">
                    <Link className="underline font-semibold" href={"/proofs/" + batch.id}>Batch {batch.id}</Link>
                    <span className="badge-upcoming">{batch.status}</span>
                  </div>
                  <dl className="detail-list wallet-details break-all">
                    <div><dt>Events</dt><dd>{batch.eventCount}</dd></div>
                    <div><dt>Merkle root</dt><dd>{batch.merkleRoot}</dd></div>
                    <div><dt>Confirmations</dt><dd>{batch.confirmations} / {batch.requiredConfirmations}</dd></div>
                    <div>
                      <dt>Timestamp</dt>
                      <dd><time dateTime={batch.confirmedAt ?? batch.createdAt}>{dateFormat.format(new Date(batch.confirmedAt ?? batch.createdAt))}</time></dd>
                    </div>
                    {batch.anchorTransactionHash && (
                      <div>
                        <dt>Cardano Preprod tx</dt>
                        <dd>
                          <a className="underline inline-flex items-center gap-1" href={anchorExplorer(batch.anchorTransactionHash)} target="_blank" rel="noreferrer">
                            {batch.anchorTransactionHash} <ExternalLink size={12} aria-hidden="true" />
                          </a>
                        </dd>
                      </div>
                    )}
                  </dl>
                </article>
              ))}
            </div>
          )}
        </section>
        {error && <p role="alert" className="wallet-notice">{error}</p>}
        {notice && <p role="status" className="wallet-notice">{notice}</p>}
      </div>
    </>
  );
}
