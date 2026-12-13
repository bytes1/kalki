"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { usePublicationAccount } from "@/components/social/publication-account";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { parseCardanoAddress } from "@/lib/cardano/address";
import { encodedWalletProof } from "@/lib/cardano/browser-wallet";
import { assetUnit, explorer, lovelace, toAmount, type PaymentStatus, type PaymentType, type Recipient, type RequestView } from "@/lib/payments/contracts";
import { requestSocial } from "@/lib/social-signing/client";
import { paymentAmount } from "@/lib/payments/display";
import { PaymentAction, paymentStatus } from "./payment-dialog";
import { useKalkiWallet } from "./wallet-provider";

type History = { items: { id: string; outgoing: boolean; type: PaymentType; status: PaymentStatus; asset: string;
  amount: string; hash: string | null; at: string; counterparty: string }[];
  requests: { token: string; asset: string; amount: string; expiresAt: string; fulfilledAt: string | null; active: boolean }[] };
const names: Record<PaymentType, string> = { transfer: "Transfer", publication_tip: "Publication tip", creator_tip: "Creator tip", payment_request: "Payment request" };

export function WalletPayments() {
  const { accountKey, paymentsEnabled, profile } = usePublicationAccount();
  return paymentsEnabled && accountKey && profile ? <PaymentSettings key={accountKey} /> : <section className="detail-panel">
    <h2>Payments</h2><p>{accountKey && !profile ? "Create a public profile to use payments." : "Sign in with a public profile where Preprod payments are available."}</p>
    <PaymentAction label="Send" target={{}} />
  </section>;
}

function PaymentSettings() {
  const { connection, mismatch } = useKalkiWallet();
  const [destination, setDestination] = useState<Recipient | null>();
  const [history, setHistory] = useState<History>();
  const [address, setAddress] = useState("");
  const [asset, setAsset] = useState(lovelace);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [minutes, setMinutes] = useState("60");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState<string>();
  const [working, setWorking] = useState(false);
  const lock = useRef(false);
  const ready = connection && !mismatch && connection.snapshot.networkId === 0;

  useEffect(() => {
    let current = true;
    void Promise.all([requestSocial<{ destination: Recipient | null }>("payments/destination"), requestSocial<History>("payments/history")])
      .then(([{ destination }, history]) => { if (current) { setDestination(destination); setHistory(history); } })
      .catch((cause: Error) => { if (current) setError(cause.message); });
    return () => { current = false; };
  }, []);

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setWorking(true); setError("");
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The wallet declined or could not complete the request."); }
    finally { lock.current = false; setWorking(false); }
  }

  const updateHistory = async () => setHistory(await requestSocial<History>("payments/history"));

  function updateDestination(action: "set" | "disable", supplied?: string) {
    void run(async () => {
      if (!ready || !connection) return;
      const challenge = await requestSocial<{ id: string; address: string; identityAddress: string; message: string }>(
        "payments/destination/challenge", action === "set" ? { action, address: supplied } : { action });
      const identity = parseCardanoAddress(challenge.identityAddress);
      const payment = parseCardanoAddress(challenge.address);
      if (!identity || !payment) throw new Error("The authorization address could not be verified.");
      const proof = await encodedWalletProof(connection.api, identity, challenge.message);
      const separate = action === "set" && challenge.identityAddress !== challenge.address;
      const result = await requestSocial<{ destination: Recipient | null }>("payments/destination/verify", {
        id: challenge.id, identity: proof, ...(separate && { payment: await encodedWalletProof(connection.api, payment, challenge.message) }),
      });
      setDestination(result.destination);
      setAddress("");
      await updateHistory();
    });
  }

  function createRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const unit = assetUnit.parse(asset.trim().toLowerCase());
      await requestSocial<RequestView>("payment-requests", { asset: unit, amount: toAmount(unit, amount.trim()), description: description.trim(), minutes: Number(minutes) });
      setAmount(""); setDescription("");
      await updateHistory();
    });
  }

  return <>
    <section className="detail-panel detail-stack">
      <h2>Payments</h2>
      <div className="action-row"><PaymentAction label="Send" target={{}} /></div>
      <h3>Receive payments</h3>
      <p>Kalki discloses your verified address to people initiating a payment. Cardano transactions are public. Disabling your address blocks new Kalki payments. Independent blockchain transfers remain possible.</p>
      <p className="break-all">{destination ? destination.address : destination === null ? "Receiving disabled" : "Loading receiving address…"}</p>
      {!ready && <p>Connect the signed-in Preprod wallet to update your receiving address.</p>}
      <form className="detail-stack" onSubmit={(event) => { event.preventDefault(); updateDestination("set", address.trim() || connection?.snapshot.payment.address); }}>
        <label>Receiving address <Input value={address} onChange={(event) => setAddress(event.target.value)} maxLength={160}
          placeholder="Use connected wallet address" disabled={!ready || working} /></label>
        <div className="action-row">
          <Button type="submit" variant="outline" disabled={!ready || working}>{destination ? "Change receiving address" : "Enable receiving"}</Button>
          {destination && <Button type="button" variant="outline" disabled={!ready || working} onClick={() => updateDestination("disable")}>Disable receiving</Button>}
        </div>
      </form>
      <h3>Request payment</h3>
      {destination ? <form className="detail-stack" onSubmit={createRequest}>
        <label>Asset <select className="block rounded border bg-background p-2" value={asset === lovelace ? "ada" : "native"}
          onChange={(event) => { setAsset(event.target.value === "ada" ? lovelace : ""); setAmount(""); }}>
          <option value="ada">ADA</option><option value="native">Native token</option>
        </select></label>
        {asset !== lovelace && <label>Full asset unit <Input required value={asset} maxLength={120} onChange={(event) => setAsset(event.target.value)} /></label>}
        <label>{asset === lovelace ? "Amount in ADA" : "Amount in raw units"}<Input required value={amount} maxLength={24} onChange={(event) => setAmount(event.target.value)} /></label>
        <label>Public description (optional)<Input value={description} maxLength={120} onChange={(event) => setDescription(event.target.value)} /></label>
        <label>Expires in minutes <Input type="number" required min={5} max={10_080} value={minutes} onChange={(event) => setMinutes(event.target.value)} /></label>
        <Button type="submit" variant="outline" disabled={working}>Create payment request</Button>
      </form> : <p>Enable receiving to create a request.</p>}
      {history?.requests.map((request) => <div key={request.token} className="detail-stack">
        <p className="break-all">{paymentAmount(request.asset, request.amount)} · {request.active ? `Expires ${new Date(request.expiresAt).toLocaleString()}` : request.fulfilledAt ? "Fulfilled" : "Inactive"}</p>
        {request.active && <div className="action-row">
          <Button variant="outline" size="sm" asChild><Link href={`/pay/${request.token}`}>Open request</Link></Button>
          <Button variant="outline" size="sm" onClick={() => void run(async () => {
            await navigator.clipboard.writeText(new URL(`/pay/${request.token}`, location.origin).href); setCopied(request.token);
          })}>{copied === request.token ? "Copied" : "Copy request link"}</Button>
          <Button variant="outline" size="sm" disabled={working} onClick={() => void run(async () => {
            await requestSocial(`payment-requests/${request.token}`, undefined, "DELETE"); await updateHistory();
          })}>Cancel request</Button>
        </div>}
      </div>)}
      {error && <p role="alert">{error}</p>}
    </section>
    <section className="detail-panel detail-stack">
      <h2>Transaction history</h2>
      <p>Cardano Preprod activity associated with your Kalki payments.</p>
      <div className="action-row"><Button variant="outline" size="sm" disabled={working} onClick={() => void run(updateHistory)}>Refresh history</Button></div>
      {history?.items.length === 0 && <p>No Kalki payments yet.</p>}
      {history?.items.map((item) => <div key={item.id} className="detail-stack">
        <strong>{item.outgoing ? "Outgoing" : "Incoming"} · {names[item.type]} · @{item.counterparty}</strong>
        <p className="break-all">{paymentAmount(item.asset, item.amount)} · {paymentStatus[item.status]} · <time dateTime={item.at}>{new Date(item.at).toLocaleString()}</time></p>
        {item.hash && <a className="break-all underline" href={explorer(item.hash)} target="_blank" rel="noreferrer">{item.hash}</a>}
        <div className="action-row"><PaymentAction label="View payment" target={{ existing: item.id, readOnly: !item.outgoing }} /></div>
      </div>)}
    </section>
  </>;
}
