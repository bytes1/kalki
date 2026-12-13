import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { PageHeading } from "@/components/shared/page-heading";
import { getDatabase } from "@/db";
import { anchorExplorer } from "@/lib/anchors/contracts";
import { createRuntimeAnchorService } from "@/lib/anchors/http";
import { publicId } from "@/lib/social-signing/validation";

export const metadata: Metadata = { title: "Anchor Batch Manifest" };

export default async function BatchDetailPage({ params }: { params: Promise<{ batchId: string }> }) {
  const { batchId } = await params;
  if (!publicId.safeParse(batchId).success || !process.env.DATABASE_URL) notFound();
  const { service } = createRuntimeAnchorService(getDatabase());
  const data = await Promise.all([
    service.getBatch(batchId),
    service.getBatchManifest(batchId),
  ]).catch(() => null);
  if (!data) notFound();
  const [{ batch }, { manifest }] = data;

  return (
    <>
      <PageHeading title="Anchor Batch" description="Commitment-only portable manifest (Cardano Preprod)." />
      <div className="detail-stack">
        <section className="detail-panel detail-stack">
          <div className="profile-section-heading">
            <h2>Batch {batch.id}</h2>
            <span className="badge-upcoming">{batch.status}</span>
          </div>
          <dl className="detail-list wallet-details break-all">
            <div><dt>Protocol</dt><dd>{manifest.protocol} v{manifest.version} ({manifest.hashAlgorithm})</dd></div>
            <div><dt>Network</dt><dd>Cardano Preprod (Testnet)</dd></div>
            <div><dt>Metadata label</dt><dd>{batch.metadataLabel}</dd></div>
            <div><dt>Event count</dt><dd>{batch.eventCount}</dd></div>
            <div><dt>Merkle root</dt><dd>{batch.merkleRoot}</dd></div>
            <div><dt>Manifest digest</dt><dd>{batch.manifestDigest}</dd></div>
            <div><dt>Previous batch root</dt><dd>{batch.previousBatchRoot ?? "none"}</dd></div>
            <div><dt>Confirmations</dt><dd>{batch.confirmations} / {batch.requiredConfirmations}</dd></div>
            {batch.anchorTransactionHash && (
              <div>
                <dt>Transaction hash</dt>
                <dd>
                  <a className="underline inline-flex items-center gap-1" href={anchorExplorer(batch.anchorTransactionHash)} target="_blank" rel="noreferrer">
                    {batch.anchorTransactionHash} <ExternalLink size={12} aria-hidden="true" />
                  </a>
                </dd>
              </div>
            )}
          </dl>
          <div className="action-row">
            <a className="underline" href={`/api/v1/anchors/${batch.id}/manifest`} target="_blank" rel="noreferrer">
              Download manifest JSON
            </a>
            <Link className="underline" href="/proofs">Back to anchor explorer</Link>
          </div>
        </section>

        <section className="detail-panel detail-stack">
          <h2>Committed leaves ({manifest.leaves.length})</h2>
          <p className="detail-note">
            Only SHA-256 event commitments and leaf hashes are exposed here; deleted or private content is never republished.
          </p>
          <dl className="detail-list wallet-details break-all">
            {manifest.leaves.map((leaf) => (
              <div key={leaf.eventId}>
                <dt>Leaf #{leaf.index}</dt>
                <dd>
                  <span>Event: {leaf.eventId}</span>
                  <span className="block text-xs">Leaf hash: {leaf.leafHash}</span>
                  <a className="underline text-xs" href={`/api/v1/events/${leaf.eventId}/proof`} target="_blank" rel="noreferrer">
                    Inspect proof JSON
                  </a>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </>
  );
}
