import "server-only";
import { and, desc, eq, inArray, lte, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { paymentIntents, paymentReceipts, paymentRequests, profiles } from "@/db/schema";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { verifyWalletSignature } from "@/lib/cardano/signatures";
import { lockPublicTarget, requireUnblocked, type GraphTransaction } from "@/lib/social-graph/policy";
import { SocialFailure } from "@/lib/social-signing/errors";
import { activeDestination, expiredRequest, paymentProfile, recipientByHandle, recipientFor, requestAccessible, type PaymentIdentity } from "./destinations";
import { lovelace, paymentAddress, refKey, validAmount, type bindInput, type intentInput, type IntentView, type PaymentStatus } from "./contracts";
import { buildPayment, matchChainPayment } from "./build";
import { attachPaymentWitness } from "./ledger";
import type { ChainProvider } from "./provider";
import type { z } from "zod";

type Row = typeof paymentIntents.$inferSelect;
type DB = AuthDatabase | GraphTransaction;
const hold: PaymentStatus[] = ["created", "awaiting_approval"];
const submitted: PaymentStatus[] = ["submission_uncertain", "submitted", "included", "confirmed", "reconciliation_required"];
const visibleIncoming: PaymentStatus[] = ["included", "confirmed", "reconciliation_required"];
const missing = () => new SocialFailure(404, "PAYMENT_NOT_FOUND", "No such Kalki payment.");
const closed = () => new SocialFailure(409, "PAYMENT_STATE", "This payment can no longer be sent. Check its stored status.");
const stale = () => new SocialFailure(409, "PAYMENT_EXPIRED", "This payment expired. Review a new payment.");

function view(row: Row, recipient: IntentView["recipient"], depth: number): IntentView {
  return {
    id: row.id, type: row.type, status: row.status, sender: row.senderAddress, recipient, asset: row.asset,
    amount: row.amount, expiresAt: row.expiresAt.toISOString(), hash: row.txHash, fee: row.fee, minLovelace: row.minimumLovelace,
    outputLovelace: row.outputLovelace, confirmations: row.confirmations, requiredConfirmations: depth,
  };
}

function shape(row: Row) {
  if (!row.unsigned || !row.outputLovelace || !row.senderProof || !row.txHash) throw closed();
  return { sender: row.senderAddress, recipient: row.recipientAddress, asset: row.asset, amount: row.amount, outputLovelace: row.outputLovelace };
}

export function paymentService(db: AuthDatabase, chain: ChainProvider, depth: number) {
  async function present(layer: DB, row: Row) {
    const intent = view(row, await recipientFor(layer, row.recipientProfileId, row.destinationId, true), depth);
    if (row.status !== "confirmed") return intent;
    const [receipt] = await layer.select().from(paymentReceipts).where(eq(paymentReceipts.intentId, row.id));
    if (!receipt) throw closed();
    return { ...intent, receipt: { outputIndex: receipt.outputIndex, blockHeight: receipt.blockHeight,
      blockHash: receipt.blockHash, confirmedAt: receipt.confirmedAt.toISOString() } };
  }

  async function own(layer: DB, userId: string, id: string) {
    const [row] = await layer.select().from(paymentIntents).where(and(eq(paymentIntents.id, id), eq(paymentIntents.senderUserId, userId)));
    if (!row) throw missing();
    return row;
  }

  function lockRequest(tx: GraphTransaction, id: string) {
    return tx.select().from(paymentRequests).where(eq(paymentRequests.id, id)).for("update").then(([row]) => row);
  }

  async function locked(tx: GraphTransaction, userId: string, id: string) {
    const candidate = await own(tx, userId, id);
    const request = candidate.requestId ? await lockRequest(tx, candidate.requestId) : null;
    const [row] = await tx.select().from(paymentIntents)
      .where(and(eq(paymentIntents.id, id), eq(paymentIntents.senderUserId, userId))).for("update");
    if (!row) throw missing();
    return { row, request };
  }

  async function eligible(tx: GraphTransaction, row: Row, request: typeof paymentRequests.$inferSelect | null | undefined) {
    if (row.expiresAt <= new Date()) throw stale();
    if (row.requestId && (!request || !requestAccessible(request) || request.destinationId !== row.destinationId)) throw expiredRequest();
    if (row.publicationId) {
      const publication = await lockPublicTarget(tx, row.senderProfileId, row.publicationId, "TIP_TARGET_UNAVAILABLE", "This publication cannot receive a tip.");
      if (publication.authorProfileId !== row.recipientProfileId) throw closed();
    } else await requireUnblocked(tx, row.senderProfileId, row.recipientProfileId);
    const destination = await activeDestination(tx, row.recipientProfileId, row.destinationId);
    if (destination.address !== row.recipientAddress || destination.credentialHash === row.senderCredential) throw closed();
  }

  async function create(identity: PaymentIdentity, origin: string, data: z.infer<typeof intentInput>) {
    const sender = paymentAddress(data.sender);
    if (!sender) throw new SocialFailure(400, "INVALID_SENDER", "Choose a supported key-controlled Preprod funding address.");
    const profile = await paymentProfile(db, identity.userId);
    return db.transaction(async (tx) => {
      let request: typeof paymentRequests.$inferSelect | undefined;
      let recipientId: string, destinationId: string, asset: string, amount: string;
      let publicationId: string | null = null;
      if (data.type === "payment_request") {
        [request] = await tx.select().from(paymentRequests).where(eq(paymentRequests.token, data.token)).for("update");
        if (!request || !requestAccessible(request)) throw expiredRequest();
        ({ creatorProfileId: recipientId, destinationId, asset, amount } = request);
      } else {
        ({ asset, amount, destinationId } = data);
        if (data.type === "publication_tip") {
          publicationId = data.publicationId;
          const target = await lockPublicTarget(tx, profile.id, publicationId, "TIP_TARGET_UNAVAILABLE", "This publication cannot receive a tip.");
          recipientId = target.authorProfileId;
        } else recipientId = (await recipientByHandle(tx, data.handle)).profileId;
      }
      if (!validAmount(asset, amount)) throw new SocialFailure(400, "INVALID_AMOUNT", "That quantity exceeds the ADA supply.");
      if ((data.type === "publication_tip" || data.type === "creator_tip") && asset !== lovelace) {
        throw new SocialFailure(400, "TIP_ASSET", "Tips use ADA on Preprod.");
      }
      if (profile.id === recipientId) throw new SocialFailure(400, "SELF_PAYMENT", "Choose another profile to pay.");
      if (!publicationId) await requireUnblocked(tx, profile.id, recipientId);
      const destination = await activeDestination(tx, recipientId, destinationId);
      if (destination.credentialHash === sender.credentialHash) throw new SocialFailure(400, "SELF_PAYMENT", "The recipient and funding keys are the same.");
      const [existing] = await tx.select().from(paymentIntents).where(and(eq(paymentIntents.id, data.id), eq(paymentIntents.senderUserId, identity.userId)));
      if (existing) {
        if (existing.type !== data.type || existing.destinationId !== destination.id || existing.senderAddress !== sender.address ||
          existing.asset !== asset || existing.amount !== amount || existing.publicationId !== publicationId ||
          existing.requestId !== (request?.id ?? null)) throw closed();
        return { intent: await present(tx, existing), message: existing.senderMessage };
      }
      const now = new Date();
      if (request) await tx.update(paymentIntents).set({ status: "expired" }).where(and(
        eq(paymentIntents.requestId, request.id), inArray(paymentIntents.status, hold), lte(paymentIntents.expiresAt, now),
      ));
      const expiresAt = new Date(Math.min(now.getTime() + 600_000, request?.expiresAt.getTime() ?? Infinity));
      const message = ["Prove control of the funding key for this Kalki payment", "", "Domain: kalki.payment.v1",
        "Origin: " + origin, "Network: Cardano Preprod", "Intent: " + data.id, "Account: " + profile.id,
        "Funding address: " + sender.address, "Recipient: " + recipientId, "Destination: " + destination.id + " " + destination.address,
        "Payment type: " + data.type, "Publication: " + (publicationId ?? "none"), "Request: " + (request?.id ?? "none"),
        "Asset: " + asset, "Raw amount: " + amount, "Expires: " + expiresAt.toISOString(), "",
        "This message does not authorize spending. Review the transaction separately in your wallet.",
      ].join("\n");
      const [row] = await tx.insert(paymentIntents).values({
        id: data.id, senderUserId: identity.userId, senderProfileId: profile.id, senderAddress: sender.address,
        senderCredential: sender.credentialHash!, senderMessage: message,
        recipientProfileId: recipientId, destinationId, recipientAddress: destination.address,
        type: data.type, publicationId, requestId: request?.id, asset, amount, expiresAt,
      }).onConflictDoNothing().returning();
      if (!row) throw new SocialFailure(409, "PAYMENT_RESERVED", "A payment already exists for this request. Reconcile that payment first.");
      return { intent: await present(tx, row), message };
    });
  }

  async function bind(userId: string, id: string, data: z.infer<typeof bindInput>) {
    const candidate = await own(db, userId, id);
    if (candidate.status === "awaiting_approval") return approval(userId, id);
    if (candidate.status !== "created") throw closed();
    if (candidate.expiresAt <= new Date()) throw stale();
    const sender = paymentAddress(candidate.senderAddress);
    if (!sender || sender.credentialHash !== candidate.senderCredential || !verifyWalletSignature(data.proof, candidate.senderMessage, sender)) {
      throw new SocialFailure(403, "FUNDING_PROOF_INVALID", "A signature from the payment key that holds the inputs is required.");
    }
    const wanted = new Set(data.inputs.map(refKey));
    const [coins, params, tip, assetMetadata] = await Promise.all([
      chain.coins(sender.address), chain.params(), chain.tip(), chain.metadata?.(candidate.asset) ?? null,
    ]);
    const seconds = Math.floor((candidate.expiresAt.getTime() - Date.now()) / 1000);
    if (seconds < 30) throw stale();
    const built = await buildPayment({
      sender: candidate.senderAddress, recipient: candidate.recipientAddress, asset: candidate.asset, amount: candidate.amount,
    }, coins.filter((coin) => wanted.has(refKey(coin))), params, tip.slot + Math.min(seconds, 600));
    return db.transaction(async (tx) => {
      const { row, request } = await locked(tx, userId, id);
      await eligible(tx, row, request);
      if (row.status === "awaiting_approval") return { intent: await present(tx, row), unsigned: row.unsigned };
      if (row.status !== "created") throw closed();
      const [same] = await tx.select({ id: paymentIntents.id }).from(paymentIntents).where(eq(paymentIntents.txHash, built.hash));
      if (same) throw new SocialFailure(409, "TRANSACTION_BOUND", "This transaction is already bound to a Kalki payment.");
      const [saved] = await tx.update(paymentIntents).set({
        senderProof: data.proof, unsigned: built.unsigned, txHash: built.hash, minimumLovelace: built.minLovelace,
        outputLovelace: built.outputLovelace, fee: built.fee, expiresSlot: built.expiresSlot, status: "awaiting_approval",
      }).where(eq(paymentIntents.id, id)).returning();
      return { intent: await present(tx, saved), unsigned: saved.unsigned, assetMetadata };
    });
  }

  function approval(userId: string, id: string) {
    return db.transaction(async (tx) => {
      const { row, request } = await locked(tx, userId, id);
      if (row.status !== "awaiting_approval" || !row.unsigned) throw closed();
      await eligible(tx, row, request);
      return { intent: await present(tx, row), unsigned: row.unsigned };
    });
  }

  async function reserveSubmission(userId: string, id: string, witness: string) {
    const candidate = await own(db, userId, id);
    if (candidate.status !== "awaiting_approval" || !candidate.unsigned || !candidate.expiresSlot) throw closed();
    try { attachPaymentWitness(candidate.unsigned, witness, candidate.senderAddress); }
    catch { throw new SocialFailure(403, "INVALID_WITNESS", "The wallet witness does not sign the bound transaction with the verified funding key."); }
    if ((await chain.tip()).slot + 5 >= candidate.expiresSlot) throw stale();
    return db.transaction(async (tx) => {
      const { row, request } = await locked(tx, userId, id);
      if (row.status !== "awaiting_approval" || row.txHash !== candidate.txHash) throw closed();
      await eligible(tx, row, request);
      const [marked] = await tx.update(paymentIntents).set({ status: "submission_uncertain", submittedAt: sql`clock_timestamp()` })
        .where(eq(paymentIntents.id, row.id)).returning();
      return { intent: await present(tx, marked) };
    });
  }

  async function submittedHash(userId: string, id: string, hash: string) {
    const row = await own(db, userId, id);
    if (row.txHash !== hash) throw new SocialFailure(409, "HASH_MISMATCH", "The wallet returned a different transaction hash. Check the original bound hash.");
    if (!submitted.includes(row.status)) throw closed();
    const [updated] = await db.update(paymentIntents).set({ status: "submitted" }).where(and(
      eq(paymentIntents.id, id), eq(paymentIntents.status, "submission_uncertain"),
    )).returning();
    return { intent: await present(db, updated ?? await own(db, userId, id)) };
  }

  function cancel(userId: string, id: string) {
    return db.transaction(async (tx) => {
      const { row } = await locked(tx, userId, id);
      if (!hold.includes(row.status) && row.status !== "cancelled") throw closed();
      const [updated] = await tx.update(paymentIntents).set({ status: "cancelled" }).where(eq(paymentIntents.id, id)).returning();
      return { intent: await present(tx, updated) };
    });
  }

  async function reconcile(userId: string, id: string) {
    const snapshot = await own(db, userId, id);
    if (hold.includes(snapshot.status) && snapshot.expiresAt <= new Date()) {
      await db.update(paymentIntents).set({ status: "expired" }).where(and(eq(paymentIntents.id, id), inArray(paymentIntents.status, hold)));
      return { intent: await present(db, await own(db, userId, id)) };
    }
    if (!submitted.includes(snapshot.status) || !snapshot.txHash || !snapshot.unsigned) return { intent: await present(db, snapshot) };
    const [observed, tip] = await Promise.all([chain.transaction(snapshot.txHash), chain.tip()]);
    const block = observed ? await chain.canonicalBlock(observed.blockHeight) : null;
    const match = observed && matchChainPayment(observed, snapshot.unsigned, shape(snapshot), snapshot.senderCredential);
    const canonical = observed && block?.hash === observed.blockHash && block.slot === observed.slot &&
      block.height === observed.blockHeight && tip.height >= block.height && tip.slot >= block.slot;
    // The canonical block's slot can equal only its own slot, which is also the transaction inclusion slot.
    const confirmations = canonical && observed && match ? tip.height - observed.blockHeight + 1 : 0;
    return db.transaction(async (tx) => {
      const { row } = await locked(tx, userId, id);
      if (row.reconcileVersion !== snapshot.reconcileVersion || !submitted.includes(row.status)) return { intent: await present(tx, row) };
      let status: PaymentStatus = row.status;
      if (canonical && match) status = confirmations >= depth ? "confirmed" : "included";
      else if (observed || row.status === "included" || row.status === "confirmed" || row.status === "reconciliation_required") status = "reconciliation_required";
      else if (row.expiresSlot && tip.slot > row.expiresSlot + 120) status = "failed";
      const now = new Date();
      if (status === "confirmed" && match && observed && row.txHash) {
        await tx.insert(paymentReceipts).values({
          intentId: id, network: "preprod", txHash: row.txHash, outputIndex: match.index, asset: match.asset,
          amount: match.amount, recipientAddress: match.address, blockHeight: observed.blockHeight, blockHash: observed.blockHash,
          confirmedAt: row.confirmedAt ?? now,
        }).onConflictDoUpdate({
          target: paymentReceipts.intentId, set: { blockHeight: observed.blockHeight, blockHash: observed.blockHash, confirmedAt: row.confirmedAt ?? now },
        });
        if (row.requestId) await tx.update(paymentRequests).set({ fulfilledAt: sql`coalesce(${paymentRequests.fulfilledAt}, clock_timestamp())` })
          .where(eq(paymentRequests.id, row.requestId));
      }
      const [updated] = await tx.update(paymentIntents).set({
        status, confirmations, reconcileVersion: row.reconcileVersion + 1,
        confirmedAt: status === "confirmed" ? row.confirmedAt ?? now : null,
      }).where(eq(paymentIntents.id, id)).returning();
      return { intent: await present(tx, updated) };
    });
  }

  async function history(identity: PaymentIdentity) {
    const profile = await paymentProfile(db, identity.userId);
    const payer = alias(profiles, "payer");
    const target = alias(profiles, "target");
    const rows = await db.select({
      id: paymentIntents.id, outgoing: sql<boolean>`${paymentIntents.senderUserId} = ${identity.userId}`,
      type: paymentIntents.type, status: paymentIntents.status, asset: paymentIntents.asset, amount: paymentIntents.amount,
      hash: paymentIntents.txHash, at: paymentIntents.createdAt, payer: payer.handle, target: target.handle,
    }).from(paymentIntents).innerJoin(payer, eq(payer.id, paymentIntents.senderProfileId))
      .innerJoin(target, eq(target.id, paymentIntents.recipientProfileId))
      .where(or(eq(paymentIntents.senderUserId, identity.userId), and(eq(paymentIntents.recipientProfileId, profile.id),
        inArray(paymentIntents.status, visibleIncoming))))
      .orderBy(desc(paymentIntents.createdAt), desc(paymentIntents.id)).limit(30);
    const requests = await db.select({
      token: paymentRequests.token, asset: paymentRequests.asset, amount: paymentRequests.amount,
      expiresAt: paymentRequests.expiresAt, fulfilledAt: paymentRequests.fulfilledAt,
      active: sql<boolean>`(${paymentRequests.cancelledAt} is null and ${paymentRequests.fulfilledAt} is null
        and ${paymentRequests.expiresAt} > clock_timestamp() and ${paymentRequests.destinationId} in
        (select id from payment_destinations where disabled_at is null))`,
    }).from(paymentRequests).where(eq(paymentRequests.creatorProfileId, profile.id)).orderBy(desc(paymentRequests.createdAt)).limit(10);
    return { items: rows.map(({ payer, target, ...row }) => ({ ...row, counterparty: row.outgoing ? target : payer })), requests };
  }
  async function read(userId: string, id: string) {
    const profile = await paymentProfile(db, userId);
    const [row] = await db.select().from(paymentIntents).where(and(eq(paymentIntents.id, id), or(
      eq(paymentIntents.senderUserId, userId), and(eq(paymentIntents.recipientProfileId, profile.id), inArray(paymentIntents.status, visibleIncoming)),
    )));
    if (!row) throw missing();
    return { intent: await present(db, row), outgoing: row.senderUserId === userId };
  }

  return { create, bind, approval, reserveSubmission, submittedHash, cancel, reconcile, history, read };
}
