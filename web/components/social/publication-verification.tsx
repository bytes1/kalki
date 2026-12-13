"use client";

import { useState } from "react";
import Link from "next/link";
import { Copy, Download, ExternalLink, RefreshCw, ShieldAlert, ShieldCheck, Clock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { anchorExplorer, type EventVerificationView, type PublicationAnchorBadge } from "@/lib/anchors/contracts";
import { verifyMerkleProof } from "@/lib/anchors/merkle";
import { requestSocial } from "@/lib/social-signing/client";

const badgeLabels: Record<PublicationAnchorBadge, string> = {
  signed: "Cryptographically signed",
  awaiting_anchor: "Awaiting blockchain anchor",
  pending: "Anchor transaction pending",
  anchored: "Cardano-anchored",
};

const overallLabels: Record<EventVerificationView["overallStatus"], string> = {
  anchored: "Cardano-anchored",
  pending: "Anchor transaction pending",
  awaiting_anchor: "Awaiting blockchain anchor",
  signed: "Cryptographically signed",
  unavailable: "Verification unavailable",
  failed: "Verification failed",
};

export function PublicationVerificationControl({
  publicationId,
  version,
  anchor,
}: {
  publicationId: string;
  version: number;
  anchor?: {
    eventId: string;
    status: PublicationAnchorBadge;
    batchId: string | null;
    transactionHash: string | null;
  };
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<EventVerificationView | null>(null);
  const [localMathOk, setLocalMathOk] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function loadVerification(refresh = false) {
    setBusy(true);
    setError("");
    try {
      const path = `posts/${encodeURIComponent(publicationId)}/verification` + (refresh ? "?refresh=1" : "");
      const res = await requestSocial<EventVerificationView>(path);
      setData(res);
      if (res.proof) {
        const local = verifyMerkleProof(res.proof, {
          expectedRoot: res.batch?.merkleRoot,
          canonicalEvent: res.publicEvent?.canonical,
        });
        setLocalMathOk(local.valid);
      } else {
        setLocalMathOk(null);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load verification details.");
    } finally {
      setBusy(false);
    }
  }

  function openDialog() {
    setOpen(true);
    void loadVerification(false);
  }

  async function copyProof() {
    if (!data?.proof) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(data.proof, null, 2));
      toast.success("Merkle proof copied");
    } catch {
      toast.error("Could not copy proof");
    }
  }

  function exportProof() {
    if (!data?.proof) return;
    const blob = new Blob([JSON.stringify(data.proof, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `kalki-proof-${data.eventId.slice(0, 12)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const badgeStatus = anchor?.status ?? "signed";
  const BadgeIcon = badgeStatus === "anchored" ? ShieldCheck : badgeStatus === "pending" ? Clock : ShieldAlert;

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={openDialog}
        aria-label={"Verify publication · " + badgeLabels[badgeStatus]}
        title={badgeLabels[badgeStatus]}
      >
        <BadgeIcon size={14} aria-hidden="true" />
        <span>{badgeStatus === "anchored" ? "Cardano-anchored" : "Verify"}</span>
      </Button>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="publication-sheet overflow-y-auto">
          <SheetHeader>
            <SheetTitle>Verify publication authenticity</SheetTitle>
            <SheetDescription>
              Cardano Preprod (Testnet) · SHA-256 Merkle inclusion &amp; Ed25519 signature verification.
            </SheetDescription>
          </SheetHeader>
          <div className="detail-stack px-4 pb-4">
            {busy && !data && <p role="status">Verifying signed event and Cardano anchor…</p>}
            {error && <p role="alert" className="wallet-notice">{error}</p>}
            {data && (
              <>
                <div className="action-row">
                  <span className="badge-upcoming" role="status">{overallLabels[data.overallStatus]}</span>
                  {localMathOk !== null && (
                    <span className="detail-note">
                      Browser Merkle check: {localMathOk ? "Valid" : "Mismatch"}
                    </span>
                  )}
                </div>

                <dl className="detail-list wallet-details break-all">
                  <div><dt>Publication ID</dt><dd>{data.publicationId ?? publicationId}</dd></div>
                  <div><dt>Publication version</dt><dd>v{data.publicationVersion ?? version}</dd></div>
                  <div><dt>Signed event ID</dt><dd>{data.eventId}</dd></div>
                  <div><dt>Event signature</dt><dd>{data.checks.eventSignatureValid ? "Valid Ed25519 signature" : "Invalid"}</dd></div>
                  <div><dt>Delegation certificate</dt><dd>{data.checks.delegationCertificateValid ? "Valid CIP-8 & possession proof" : "Invalid"}</dd></div>
                  <div>
                    <dt>Current delegation status</dt>
                    <dd>
                      {data.checks.delegationCurrentlyActive
                        ? "Active"
                        : data.checks.delegationRevokedAt
                          ? `Revoked (${new Date(data.checks.delegationRevokedAt).toLocaleString()})`
                          : "Expired or inactive"}
                    </dd>
                  </div>
                  <div>
                    <dt>Merkle inclusion</dt>
                    <dd>
                      {data.checks.merkleInclusionValid === true
                        ? `Included (leaf ${data.proof?.leafIndex} of ${data.proof?.eventCount})`
                        : data.checks.merkleInclusionValid === false
                          ? "Invalid proof"
                          : "Not yet included in an anchor batch"}
                    </dd>
                  </div>
                  {data.batch && (
                    <>
                      <div>
                        <dt>Batch ID</dt>
                        <dd>
                          <Link className="underline" href={"/proofs/" + data.batch.id}>{data.batch.id}</Link>
                        </dd>
                      </div>
                      <div><dt>Merkle root</dt><dd>{data.batch.merkleRoot}</dd></div>
                      <div>
                        <dt>Cardano transaction</dt>
                        <dd>
                          {data.batch.anchorTransactionHash ? (
                            <a
                              className="underline inline-flex items-center gap-1"
                              href={anchorExplorer(data.batch.anchorTransactionHash)}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {data.batch.anchorTransactionHash} <ExternalLink size={12} aria-hidden="true" />
                            </a>
                          ) : "Not yet submitted"}
                        </dd>
                      </div>
                      <div>
                        <dt>Confirmation status</dt>
                        <dd>
                          {data.batch.status} ({data.batch.confirmations} / {data.batch.requiredConfirmations} blocks)
                          {data.checks.onchainMetadataVerified === true ? " · On-chain metadata verified" : ""}
                        </dd>
                      </div>
                    </>
                  )}
                </dl>

                <div className="detail-stack">
                  <p className="detail-note">
                    {data.commitmentOnly
                      ? "Commitment-only verification shown; full historical content is not republished."
                      : "Full canonical event bytes verified against the signed event ID."}
                  </p>
                  {data.limitations.map((note) => (
                    <p key={note} className="detail-note">{note}</p>
                  ))}
                </div>

                <div className="action-row">
                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void loadVerification(true)}>
                    <RefreshCw size={14} aria-hidden="true" /> {busy ? "Verifying…" : "Verify again"}
                  </Button>
                  {data.proof && (
                    <>
                      <Button type="button" size="sm" variant="outline" onClick={() => void copyProof()}>
                        <Copy size={14} aria-hidden="true" /> Copy proof
                      </Button>
                      <Button type="button" size="sm" variant="outline" onClick={exportProof}>
                        <Download size={14} aria-hidden="true" /> Export proof JSON
                      </Button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
