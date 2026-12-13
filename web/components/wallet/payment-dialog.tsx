"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { usePublicationAccount } from "@/components/social/publication-account";
import { formatAda, walletErrorCode } from "@/lib/cardano/browser-wallet";
import { paymentAction, pendingPayment, proveFunding, selectFunding, submitReviewed, type UnsignedPayment } from "@/lib/payments/browser";
import { explorer, lovelace, toAmount, type AssetMetadata, type IntentView, type Recipient, type RequestView } from "@/lib/payments/contracts";
import { paymentAmount } from "@/lib/payments/display";
import { requestSocial } from "@/lib/social-signing/client";
import { useKalkiWallet } from "./wallet-provider";

type Target = { handle?: string; tip?: boolean; publicationId?: string; request?: RequestView; existing?: string; readOnly?: boolean };
export const paymentStatus: Record<IntentView["status"], string> = {
  created: "Created", awaiting_approval: "Awaiting wallet approval", submission_uncertain: "Submission uncertain",
  submitted: "Submitted", included: "Included on-chain", confirmed: "Confirmed", cancelled: "Cancelled",
  expired: "Expired", failed: "Failed", reconciliation_required: "Reconciliation required",
};

export function PaymentAction({ label, target, compact = false, ownerId }: {
  label: string; target: Target; compact?: boolean; ownerId?: string;
}) {
  const { paymentsEnabled, accountKey, profile } = usePublicationAccount();
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const open = Boolean(accountKey && openedFor === accountKey && paymentsEnabled);
  return <>
    <Button size="sm" variant={compact ? "ghost" : "outline"} disabled={!paymentsEnabled || !profile || profile.id === ownerId}
      onClick={() => setOpenedFor(accountKey)}>{label}</Button>
    {open && <PaymentDialog title={label} target={target} close={() => setOpenedFor(null)} />}
  </>;
}

function PaymentDialog({ title, target, close }: { title: string; target: Target; close: () => void }) {
  const wallet = useKalkiWallet();
  const { changed } = usePublicationAccount();
  const router = useRouter();
  const [handle, setHandle] = useState(target.handle ?? "");
  const [recipient, setRecipient] = useState(target.request?.recipient);
  const [asset, setAsset] = useState(target.request?.asset ?? lovelace);
  const [amount, setAmount] = useState("");
  const [intent, setIntent] = useState<IntentView>();
  const [assetMetadata, setAssetMetadata] = useState<AssetMetadata | null>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const draftId = useRef<string | undefined>(undefined);
  const polls = useRef(0);
  const confirmedChanged = useRef(false);
  const id = intent?.id ?? target.existing;
  const path = id && `payments/intents/${id}`;
  const api = wallet.connection?.api;
  const walletReady = api && !wallet.mismatch && wallet.connection?.snapshot.networkId === 0;

  useEffect(() => {
    const initial = target.existing;
    if (!initial) return;
    let current = true;
    void requestSocial<{ intent: IntentView }>(`payments/intents/${initial}`).then(({ intent }) => {
      if (current) setIntent(intent);
    }).catch((cause: Error) => { if (current) setError(cause.message); });
    return () => { current = false; };
  }, [target.existing]);

  useEffect(() => {
    if (!id || !intent || target.readOnly || !pendingPayment(intent.status) || working || polls.current >= 8) return;
    let current = true;
    const timer = setInterval(() => {
      if (lock.current || polls.current >= 8) return;
      polls.current++;
      lock.current = true;
      void paymentAction<{ intent: IntentView }>(id, "reconcile").then(({ intent: next }) => {
        if (!current) return;
        setIntent(next);
        if (next.status === "confirmed") confirmedChanged.current = true;
      }).catch(() => {}).finally(() => { lock.current = false; });
    }, 6000);
    return () => { current = false; clearInterval(timer); };
  }, [id, intent, target.readOnly, working]);

  async function run(action: () => Promise<void>) {
    if (lock.current || working) return;
    lock.current = true;
    setWorking(true);
    setError("");
    try { await action(); }
    catch (cause) {
      setError(walletErrorCode(cause) === 2 || walletErrorCode(cause) === 3 ? "The wallet declined the request. Check the current payment status before trying again."
        : cause instanceof Error ? cause.message : "The wallet could not finish. Check the current payment status.");
      if (path) await requestSocial<{ intent: IntentView }>(path).then(({ intent }) => setIntent(intent)).catch(() => {});
    } finally { lock.current = false; setWorking(false); }
  }

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      if (!recipient || !walletReady) return;
      const quantity = target.request?.amount ?? toAmount(asset, amount.trim());
      const { sender, inputs } = await selectFunding(api, asset, quantity);
      const id = draftId.current ??= crypto.randomUUID();
      const value = { id, sender, asset, amount: quantity, destinationId: recipient.destinationId };
      const data = target.request ? { id, sender, type: "payment_request", token: target.request.token }
        : target.publicationId ? { ...value, type: "publication_tip", publicationId: target.publicationId }
        : { ...value, handle: recipient.handle, type: target.tip ? "creator_tip" : "transfer" };
      const { intent: created, message } = await requestSocial<{ intent: IntentView; message: string }>("payments/intents", data);
      const proof = await proveFunding(api, sender, message);
      const prepared = await paymentAction<UnsignedPayment>(created.id, "bind", { proof, inputs });
      setIntent(prepared.intent);
      setAssetMetadata(prepared.assetMetadata);
    });
  }

  return <Sheet open onOpenChange={(open) => {
    if (open || working) return;
    close();
    if (confirmedChanged.current) { changed(); router.refresh(); }
  }}>
    <SheetContent className="publication-sheet overflow-y-auto" onEscapeKeyDown={(event) => { if (working) event.preventDefault(); }}>
      <SheetHeader>
        <SheetTitle>{title}</SheetTitle>
        <SheetDescription>Cardano Preprod · Payments are public on the blockchain.</SheetDescription>
      </SheetHeader>
      <div className="detail-stack px-4 pb-4">
        {!target.readOnly && !wallet.connection && <Button variant="outline" onClick={(event) => wallet.showWallet(event.currentTarget)}>Connect wallet</Button>}
        {!target.readOnly && wallet.connection && !walletReady && <p role="status">Connect the signed-in wallet on Preprod to pay.</p>}
        {!intent && !target.existing && <form className="detail-stack" onSubmit={prepare}>
          {!target.request && <div className="action-row">
            <Input aria-label="Recipient username" value={handle} readOnly={Boolean(target.handle)} maxLength={25}
              placeholder="@username" onChange={(event) => { setHandle(event.target.value); setRecipient(undefined); draftId.current = undefined; }} />
            <Button type="button" variant="outline" disabled={!handle.trim() || working} onClick={() => void run(async () => {
              const result = await requestSocial<{ recipient: Recipient }>(`payments/destinations/${encodeURIComponent(handle.trim().replace(/^@/, ""))}`);
              setRecipient(result.recipient); draftId.current = undefined;
            })}>Verify recipient</Button>
          </div>}
          {recipient && <p><strong>{recipient.displayName} · @{recipient.handle}</strong><br />
            <span title={recipient.address}>{recipient.address.slice(0, 22)}…{recipient.address.slice(-10)}</span></p>}
          {target.request ? <p className="break-all">{paymentAmount(asset, target.request.amount)}</p> : <>
            {!target.tip && <label>Asset <select className="block max-w-full rounded border bg-background p-2" value={asset}
              onChange={(event) => { setAsset(event.target.value); setAmount(""); draftId.current = undefined; }}>
              <option value={lovelace}>ADA{wallet.balance ? ` · ${formatAda(wallet.balance.lovelace)} available` : ""}</option>
              {wallet.balance?.assets.filter(({ quantity }) => quantity > 0n).map(({ unit, quantity }) =>
                <option key={unit} value={unit.replace(".", "")}>{unit.replace(".", "")} · {String(quantity)} raw units</option>)}
            </select></label>}
            {target.tip && <div className="action-row">{["2", "5", "10"].map((preset) => <Button key={preset} type="button" size="sm"
              variant="outline" onClick={() => { setAmount(preset); draftId.current = undefined; }}>{preset} ADA</Button>)}</div>}
            <label>{asset === lovelace ? "Amount in ADA" : "Amount in raw units"}<Input required value={amount} maxLength={24}
              inputMode={asset === lovelace ? "decimal" : "numeric"} onChange={(event) => { setAmount(event.target.value); draftId.current = undefined; }} /></label>
          </>}
          <Button type="submit" disabled={!walletReady || !recipient || working}>{working ? "Preparing…" : "Review payment"}</Button>
        </form>}
        {intent && <>
          <dl className="detail-list wallet-details break-all">
            <div><dt>Status</dt><dd role="status">{paymentStatus[intent.status]}</dd></div>
            <div><dt>Recipient</dt><dd>{intent.recipient.displayName} · @{intent.recipient.handle}</dd></div>
            <div><dt>Receiving address</dt><dd>{intent.recipient.address}</dd></div>
            <div><dt>Funding and change address</dt><dd>{intent.sender}</dd></div>
            <div><dt>Payment amount</dt><dd>{paymentAmount(intent.asset, intent.amount, assetMetadata)}</dd></div>
            {intent.asset !== lovelace && intent.outputLovelace && <div><dt>ADA sent with token</dt><dd>{paymentAmount(lovelace, intent.outputLovelace)}</dd></div>}
            {intent.fee && <div><dt>Network fee</dt><dd>{paymentAmount(lovelace, intent.fee)}</dd></div>}
            {intent.hash && <div><dt>Transaction hash</dt><dd><a href={explorer(intent.hash)} target="_blank" rel="noreferrer">{intent.hash}</a></dd></div>}
            {intent.hash && <div><dt>Confirmations</dt><dd>{intent.confirmations} / {intent.requiredConfirmations}</dd></div>}
            {intent.receipt && <div><dt>Confirmed receipt</dt><dd>Output {intent.receipt.outputIndex} · Block {intent.receipt.blockHeight}</dd></div>}
          </dl>
          {intent.hash && <p>Confirmations reduce rollback risk. Preprod payments can still roll back.</p>}
          {!target.readOnly && <div className="action-row">
            {intent.status === "awaiting_approval" && <Button disabled={!walletReady || working} onClick={() => void run(async () => {
              if (!walletReady) return;
              const result = await submitReviewed(api, intent, setIntent);
              setIntent(result.intent);
            })}>Confirm in wallet</Button>}
            {["created", "awaiting_approval"].includes(intent.status) && <Button variant="outline" disabled={working}
              onClick={() => void run(async () => setIntent((await paymentAction<{ intent: IntentView }>(intent.id, "cancel")).intent))}>Cancel payment</Button>}
            {(pendingPayment(intent.status) || intent.status === "confirmed") && <Button variant="outline" disabled={working}
              onClick={() => void run(async () => {
                const { intent: next } = await paymentAction<{ intent: IntentView }>(intent.id, "reconcile");
                if ((next.status === "confirmed") !== (intent.status === "confirmed")) confirmedChanged.current = true;
                setIntent(next);
              })}>Refresh confirmation</Button>}
          </div>}
        </>}
        {error && <p role="alert">{error}</p>}
      </div>
    </SheetContent>
  </Sheet>;
}
