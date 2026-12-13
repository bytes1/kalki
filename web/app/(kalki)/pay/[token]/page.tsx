import { notFound } from "next/navigation";
import Link from "next/link";
import { PaymentAction } from "@/components/wallet/payment-dialog";
import { paymentAmount } from "@/lib/payments/display";
import { WalletTrigger } from "@/components/wallet/wallet-trigger";
import { PageHeading } from "@/components/shared/page-heading";
import { getDatabase } from "@/db";
import { requestToken } from "@/lib/payments/contracts";
import { readRequest } from "@/lib/payments/destinations";
import { paymentsConfig } from "@/lib/payments/provider";
import { SocialFailure } from "@/lib/social-signing/errors";

export const dynamic = "force-dynamic";

export default async function PaymentRequestPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!requestToken.safeParse(token).success) notFound();
  if (!paymentsConfig() || !process.env.DATABASE_URL) return <PageHeading title="Payment request unavailable" description="Kalki payments require Cardano Preprod verification." />;
  const request = await readRequest(getDatabase(), token).catch((error: unknown) => {
    if (error instanceof SocialFailure && [404, 410].includes(error.status)) return null;
    throw error;
  });
  if (!request) return <PageHeading title="Payment request unavailable" description="This request is expired, cancelled, fulfilled, or its receiving address has changed." />;
  return <>
    <PageHeading title="Payment request" description="Cardano Preprod" />
    <section className="detail-panel detail-stack">
      <p><Link className="underline" href={`/u/${request.recipient.handle}`}>{request.recipient.displayName} · @{request.recipient.handle}</Link></p>
      <p className="break-all">Verified destination · {request.recipient.address}</p>
      <p className="break-all">{paymentAmount(request.asset, request.amount)}</p>
      {request.description && <p>{request.description}</p>}
      <p>Expires <time dateTime={request.expiresAt}>{request.expiresAt}</time></p>
      <p>Payments require your wallet approval. Cardano transactions are public. Independent blockchain transfers cannot be prevented or reversed.</p>
      <div className="action-row"><WalletTrigger /><PaymentAction label="Pay" target={{ request }} ownerId={request.recipient.profileId} /></div>
    </section>
  </>;
}
