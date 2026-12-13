import "server-only";
import { and, desc, eq, gt, inArray, isNull, lte, notInArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  anchorBatches,
  anchorBatchEvents,
  delegations,
  publications,
  publicationVersions,
  sessions,
  socialEvents,
  socialOutbox,
} from "@/db/schema";
import type { requireAuthenticatedUser } from "@/lib/auth/current-user";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { parseCardanoAddress } from "@/lib/cardano/address";
import { verifyWalletSignature } from "@/lib/cardano/signatures";
import { paymentAddress, refKey } from "@/lib/payments/contracts";
import { SocialFailure } from "@/lib/social-signing/errors";
import { decodeSignedEvent, delegationIsActive, verifyDelegationCertificate, verifySocialEvent } from "@/lib/social-signing/verify";
import {
  ANCHOR_METADATA_LABEL,
  ANCHOR_NETWORK,
  ANCHOR_PROTOCOL_VERSION,
  EXPORTABLE_ANCHOR_EVENT_TYPES,
  type AnchorBatchStatus,
  type AnchorBatchSummary,
  type EventVerificationView,
  type PublicationAnchorBadge,
  type bindBatchInput,
  type prepareBatchInput,
} from "./contracts";
import {
  buildBatchManifest,
  buildMerkleTree,
  generateMerkleProof,
  verifyMerkleProof,
} from "./merkle";
import { isAuthorizedOperatorCredential, type AnchorProvider } from "./provider";
import { attachAnchorWitness, buildAnchorTx, verifyAnchorChainEvidence } from "./tx";
import type { z } from "zod";

export type AnchorOperator = Awaited<ReturnType<typeof requireAuthenticatedUser>>;
type BatchRow = typeof anchorBatches.$inferSelect;

const EXPORTABLE_TYPE_SET = new Set<string>(EXPORTABLE_ANCHOR_EVENT_TYPES);
const SUBMITTED_STATUSES: AnchorBatchStatus[] = ["submission_uncertain", "submitted", "included", "confirmed", "reconciliation_required"];
const TERMINAL_STATUSES: AnchorBatchStatus[] = ["confirmed", "failed"];

const STANDARD_LIMITATIONS = [
  "A Merkle proof confirms commitment membership in an anchored batch, not that an event is the latest publication version.",
  "Cardano transaction inclusion bounds acceptance after submission and does not establish the exact original user creation timestamp.",
  "A signed event timestamp alone does not prove acceptance occurred before a subsequent device key revocation.",
];

function presentBatch(row: BatchRow, depth: number): AnchorBatchSummary {
  return {
    id: row.id,
    protocolVersion: row.protocolVersion,
    networkScope: "preprod",
    merkleRoot: row.merkleRoot,
    eventCount: row.eventCount,
    manifestDigest: row.manifestDigest,
    previousBatchRoot: row.previousBatchRoot,
    metadataLabel: row.metadataLabel,
    anchorSignerAddress: row.anchorSignerAddress,
    anchorSignerCredential: row.anchorSignerCredential,
    anchorTransactionHash: row.anchorTransactionHash,
    fee: row.fee,
    outputLovelace: row.outputLovelace,
    status: row.status,
    confirmations: row.confirmations,
    requiredConfirmations: depth,
    blockHeight: row.blockHeight,
    blockHash: row.blockHash,
    createdAt: row.createdAt.toISOString(),
    submittedAt: row.submittedAt?.toISOString() ?? null,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
  };
}

export function anchorService(
  db: AuthDatabase,
  options: {
    origin: string;
    confirmationDepth: number;
    maxBatchSize: number;
    operatorCredentials: Set<string>;
    chain: AnchorProvider | null;
  },
) {
  const { origin, confirmationDepth, maxBatchSize, operatorCredentials, chain } = options;

  function requireOperator(identity: AnchorOperator) {
    const addr = parseCardanoAddress(identity.verifiedAddress);
    if (
      !addr?.credentialHash ||
      addr.networkId !== 0 ||
      !isAuthorizedOperatorCredential(addr.credentialHash, operatorCredentials)
    ) {
      throw new SocialFailure(
        403,
        "OPERATOR_UNAUTHORIZED",
        "Connect and sign in with an authorized anchor operator credential.",
      );
    }
    return addr;
  }

  function requireChain(): AnchorProvider {
    if (!chain) {
      throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "Cardano Preprod provider credentials are not configured.");
    }
    return chain;
  }

  async function eligibleCount() {
    const [row] = await db.select({ count: sql<number>`count(*)::int` })
      .from(socialOutbox)
      .innerJoin(socialEvents, eq(socialEvents.id, socialOutbox.eventId))
      .where(and(
        eq(socialEvents.projectionChanged, true),
        sql`(${socialEvents.canonical}::jsonb->>'type') in (${sql.join(EXPORTABLE_ANCHOR_EVENT_TYPES.map((t) => sql`${t}`), sql`, `)})`,
        sql`not exists (select 1 from anchor_batch_events abe where abe.event_id = ${socialOutbox.eventId} and abe.active = true)`,
      ));
    return row?.count ?? 0;
  }

  async function operatorStatus(identity: AnchorOperator | null) {
    const addr = identity ? parseCardanoAddress(identity.verifiedAddress) : null;
    const authorized = Boolean(
      identity &&
      identity.networkScope === ANCHOR_NETWORK &&
      addr?.credentialHash &&
      isAuthorizedOperatorCredential(addr.credentialHash, operatorCredentials),
    );
    const unanchoredCount = authorized ? await eligibleCount() : null;
    const [inflight] = authorized
      ? await db
          .select()
          .from(anchorBatches)
          .where(and(
            eq(anchorBatches.networkScope, ANCHOR_NETWORK),
            notInArray(anchorBatches.status, TERMINAL_STATUSES),
          ))
          .limit(1)
      : [];
    return {
      authorized,
      providerReady: Boolean(chain),
      operatorConfigured: operatorCredentials.size > 0,
      maxBatchSize,
      metadataLabel: ANCHOR_METADATA_LABEL,
      unanchoredCount,
      activeBatch: inflight ? presentBatch(inflight, confirmationDepth) : null,
    };
  }

  async function prepareBatch(identity: AnchorOperator, input: z.infer<typeof prepareBatchInput>) {
    requireOperator(identity);
    const signer = paymentAddress(input.signerAddress);
    if (!signer?.credentialHash || !isAuthorizedOperatorCredential(signer.credentialHash, operatorCredentials)) {
      throw new SocialFailure(403, "OPERATOR_UNAUTHORIZED", "The selected anchor signing address must belong to an authorized operator credential.");
    }
    const limit = Math.min(input.maxEvents ?? maxBatchSize, maxBatchSize);

    return db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('kalki.anchor.batch:preprod', 0))`);

      const now = new Date();
      // Expire unsubmitted awaiting_approval batches past deadline and release their leaves.
      const expired = await tx
        .update(anchorBatches)
        .set({ status: "failed" })
        .where(and(
          eq(anchorBatches.networkScope, ANCHOR_NETWORK),
          eq(anchorBatches.status, "awaiting_approval"),
          lte(anchorBatches.expiresAt, now),
        ))
        .returning({ id: anchorBatches.id });
      if (expired.length) {
        await tx
          .update(anchorBatchEvents)
          .set({ active: false })
          .where(inArray(anchorBatchEvents.batchId, expired.map((b) => b.id)));
      }

      const [inflight] = await tx
        .select()
        .from(anchorBatches)
        .where(and(
          eq(anchorBatches.networkScope, ANCHOR_NETWORK),
          notInArray(anchorBatches.status, TERMINAL_STATUSES),
        ))
        .limit(1);
      if (inflight) {
        throw new SocialFailure(
          409,
          "ANCHOR_IN_FLIGHT",
          "An anchor batch is already prepared or in flight. Complete or reconcile that batch before creating another.",
        );
      }

      const candidates = await tx
        .select({
          eventId: socialEvents.id,
          canonical: socialEvents.canonical,
          acceptedAt: socialEvents.acceptedAt,
        })
        .from(socialOutbox)
        .innerJoin(socialEvents, eq(socialEvents.id, socialOutbox.eventId))
        .where(and(
          eq(socialEvents.projectionChanged, true),
          sql`(${socialEvents.canonical}::jsonb->>'type') in (${sql.join(EXPORTABLE_ANCHOR_EVENT_TYPES.map((t) => sql`${t}`), sql`, `)})`,
          sql`not exists (select 1 from anchor_batch_events abe where abe.event_id = ${socialOutbox.eventId} and abe.active = true)`,
        ))
        .orderBy(socialEvents.acceptedAt, socialEvents.id)
        .limit(limit);

      if (!candidates.length) {
        throw new SocialFailure(409, "NO_ELIGIBLE_EVENTS", "No unanchored public social events are available to batch.");
      }

      const [prevConfirmed] = await tx
        .select({ id: anchorBatches.id, merkleRoot: anchorBatches.merkleRoot })
        .from(anchorBatches)
        .where(and(
          eq(anchorBatches.networkScope, ANCHOR_NETWORK),
          eq(anchorBatches.status, "confirmed"),
        ))
        .orderBy(desc(anchorBatches.confirmedAt), desc(anchorBatches.createdAt), desc(anchorBatches.id))
        .limit(1);

      const batchId = randomUUID();
      const tree = buildMerkleTree(candidates.map((c) => c.eventId));
      const { digest: manifestDigest } = buildBatchManifest({
        batchId,
        previousBatchRoot: prevConfirmed?.merkleRoot ?? null,
        tree,
      });

      const expiresAt = new Date(now.getTime() + 600_000);
      const signerMessage = [
        "Authorize Kalki Cardano social event anchor batch",
        "",
        "Domain: kalki.anchor.v1",
        "Origin: " + origin,
        "Network: Cardano Preprod",
        "Batch: " + batchId,
        "Protocol version: " + ANCHOR_PROTOCOL_VERSION,
        "Event count: " + tree.eventCount,
        "Merkle root: " + tree.root,
        "Manifest digest: " + manifestDigest,
        "Previous batch root: " + (prevConfirmed?.merkleRoot ?? "none"),
        "Signer address: " + signer.address,
        "Expires: " + expiresAt.toISOString(),
        "",
        "This message binds your operator funding key for transaction preparation. You will sign the Cardano transaction separately in your wallet.",
      ].join("\n");

      const [batch] = await tx
        .insert(anchorBatches)
        .values({
          id: batchId,
          protocolVersion: ANCHOR_PROTOCOL_VERSION,
          networkScope: ANCHOR_NETWORK,
          merkleRoot: tree.root,
          eventCount: tree.eventCount,
          manifestDigest,
          previousBatchId: prevConfirmed?.id ?? null,
          previousBatchRoot: prevConfirmed?.merkleRoot ?? null,
          metadataLabel: ANCHOR_METADATA_LABEL,
          operatorUserId: identity.userId,
          anchorSignerAddress: signer.address,
          anchorSignerCredential: signer.credentialHash,
          signerMessage,
          expiresAt,
          status: "prepared",
        })
        .returning();

      try {
        await tx.insert(anchorBatchEvents).values(
          tree.leaves.map((leaf) => ({
            batchId: batch.id,
            eventId: leaf.eventId,
            leafIndex: leaf.index,
            leafHash: leaf.leafHash,
            active: true,
          })),
        );
      } catch {
        throw new SocialFailure(409, "EVENT_ALREADY_BATCHED", "One or more events were already assigned to another batch.");
      }

      return {
        batch: presentBatch(batch, confirmationDepth),
        message: signerMessage,
      };
    });
  }

  async function bindBatch(identity: AnchorOperator, batchId: string, data: z.infer<typeof bindBatchInput>) {
    requireOperator(identity);
    const provider = requireChain();
    const [candidate] = await db.select().from(anchorBatches).where(eq(anchorBatches.id, batchId));
    if (!candidate) throw new SocialFailure(404, "BATCH_NOT_FOUND", "No such anchor batch.");
    if (candidate.status === "awaiting_approval" && candidate.unsignedTx) {
      return { batch: presentBatch(candidate, confirmationDepth), unsigned: candidate.unsignedTx };
    }
    if (candidate.status !== "prepared") {
      throw new SocialFailure(409, "ANCHOR_STATE", "This batch can no longer be bound to a new transaction.");
    }
    if (!candidate.anchorSignerAddress || !candidate.anchorSignerCredential || !candidate.signerMessage || !candidate.expiresAt) {
      throw new SocialFailure(409, "ANCHOR_STATE", "Batch signer state is incomplete.");
    }
    if (candidate.expiresAt <= new Date()) {
      await cancelOrFailPrepared(candidate.id);
      throw new SocialFailure(409, "ANCHOR_EXPIRED", "This prepared batch expired. Prepare a new batch.");
    }

    const signerAddr = paymentAddress(candidate.anchorSignerAddress);
    if (
      !signerAddr ||
      signerAddr.credentialHash !== candidate.anchorSignerCredential ||
      !isAuthorizedOperatorCredential(signerAddr.credentialHash, operatorCredentials) ||
      !verifyWalletSignature(data.proof, candidate.signerMessage, signerAddr)
    ) {
      throw new SocialFailure(403, "OPERATOR_PROOF_INVALID", "Fresh CIP-8 signature from the authorized operator funding key is required.");
    }

    const wanted = new Set(data.inputs.map(refKey));
    const [coins, params, tip] = await Promise.all([
      provider.coins(signerAddr.address),
      provider.params(),
      provider.tip(),
    ]);
    const seconds = Math.floor((candidate.expiresAt.getTime() - Date.now()) / 1000);
    if (seconds < 30) {
      await cancelOrFailPrepared(candidate.id);
      throw new SocialFailure(409, "ANCHOR_EXPIRED", "This prepared batch expired. Prepare a new batch.");
    }

    const built = await buildAnchorTx({
      signerAddress: signerAddr.address,
      coins: coins.filter((c) => wanted.has(refKey(c))),
      params,
      expiresSlot: tip.slot + Math.min(seconds, 600),
      batchId: candidate.id,
      eventCount: candidate.eventCount,
      merkleRoot: candidate.merkleRoot,
      manifestDigest: candidate.manifestDigest,
      previousBatchRoot: candidate.previousBatchRoot,
    });

    return db.transaction(async (tx) => {
      const [session] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(
          eq(sessions.id, identity.sessionId),
          eq(sessions.userId, identity.userId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, sql`clock_timestamp()`),
        ))
        .for("share");
      if (!session) throw new SocialFailure(401, "SESSION_ENDED", "Sign in again to bind an anchor transaction.");

      const [row] = await tx.select().from(anchorBatches).where(eq(anchorBatches.id, batchId)).for("update");
      if (!row) throw new SocialFailure(404, "BATCH_NOT_FOUND", "No such anchor batch.");
      if (row.status === "awaiting_approval" && row.unsignedTx) {
        return { batch: presentBatch(row, confirmationDepth), unsigned: row.unsignedTx };
      }
      if (row.status !== "prepared") {
        throw new SocialFailure(409, "ANCHOR_STATE", "This batch is no longer awaiting transaction binding.");
      }
      const [saved] = await tx
        .update(anchorBatches)
        .set({
          signerProof: data.proof,
          unsignedTx: built.unsigned,
          anchorTransactionHash: built.txHash,
          fee: built.fee,
          outputLovelace: built.outputLovelace,
          expiresSlot: built.expiresSlot,
          status: "awaiting_approval",
        })
        .where(eq(anchorBatches.id, row.id))
        .returning();
      return { batch: presentBatch(saved, confirmationDepth), unsigned: built.unsigned };
    });
  }

  async function reserveBatch(identity: AnchorOperator, batchId: string, witnessHex: string) {
    requireOperator(identity);
    const provider = requireChain();
    const [candidate] = await db.select().from(anchorBatches).where(eq(anchorBatches.id, batchId));
    if (!candidate) throw new SocialFailure(404, "BATCH_NOT_FOUND", "No such anchor batch.");
    if (
      candidate.status !== "awaiting_approval" ||
      !candidate.unsignedTx ||
      !candidate.anchorTransactionHash ||
      !candidate.anchorSignerCredential ||
      !candidate.expiresSlot
    ) {
      throw new SocialFailure(409, "ANCHOR_STATE", "This anchor batch cannot be reserved for submission.");
    }
    if (candidate.expiresAt && candidate.expiresAt <= new Date()) {
      await cancelOrFailPrepared(candidate.id);
      throw new SocialFailure(409, "ANCHOR_EXPIRED", "This anchor batch expired. Prepare a new batch.");
    }

    let signed: string;
    try {
      signed = attachAnchorWitness(
        candidate.unsignedTx,
        witnessHex,
        candidate.anchorTransactionHash,
        candidate.anchorSignerCredential,
      );
    } catch {
      throw new SocialFailure(403, "INVALID_WITNESS", "The wallet witness does not sign the bound anchor transaction with the authorized operator key.");
    }

    const tip = await provider.tip();
    if (tip.slot + 5 >= candidate.expiresSlot) {
      throw new SocialFailure(409, "ANCHOR_EXPIRED", "Anchor transaction validity window is too close to expiry.");
    }

    return db.transaction(async (tx) => {
      const [row] = await tx.select().from(anchorBatches).where(eq(anchorBatches.id, batchId)).for("update");
      if (!row || row.status !== "awaiting_approval" || row.anchorTransactionHash !== candidate.anchorTransactionHash) {
        throw new SocialFailure(409, "ANCHOR_STATE", "This anchor batch was already reserved or modified.");
      }
      const [marked] = await tx
        .update(anchorBatches)
        .set({ status: "submission_uncertain", submittedAt: sql`clock_timestamp()` })
        .where(eq(anchorBatches.id, row.id))
        .returning();
      return { batch: presentBatch(marked, confirmationDepth), signed };
    });
  }

  async function markBatchSubmitted(identity: AnchorOperator, batchId: string, hash: string) {
    requireOperator(identity);
    const [row] = await db.select().from(anchorBatches).where(eq(anchorBatches.id, batchId));
    if (!row) throw new SocialFailure(404, "BATCH_NOT_FOUND", "No such anchor batch.");
    if (row.anchorTransactionHash !== hash) {
      throw new SocialFailure(409, "HASH_MISMATCH", "The wallet returned a different transaction hash. Reconcile the original bound hash.");
    }
    if (!SUBMITTED_STATUSES.includes(row.status)) {
      throw new SocialFailure(409, "ANCHOR_STATE", "This anchor batch cannot transition to submitted.");
    }
    const [updated] = await db
      .update(anchorBatches)
      .set({ status: "submitted" })
      .where(and(eq(anchorBatches.id, batchId), eq(anchorBatches.status, "submission_uncertain")))
      .returning();
    return { batch: presentBatch(updated ?? row, confirmationDepth) };
  }

  async function cancelOrFailPrepared(batchId: string) {
    return db.transaction(async (tx) => {
      const [row] = await tx.select().from(anchorBatches).where(eq(anchorBatches.id, batchId)).for("update");
      if (!row) throw new SocialFailure(404, "BATCH_NOT_FOUND", "No such anchor batch.");
      if (row.status !== "prepared" && row.status !== "awaiting_approval") {
        throw new SocialFailure(409, "ANCHOR_STATE", "Only unsubmitted batches can be cancelled; reconcile the original transaction hash.");
      }
      await tx.update(anchorBatches).set({ status: "failed" }).where(eq(anchorBatches.id, row.id));
      await tx.update(anchorBatchEvents).set({ active: false }).where(eq(anchorBatchEvents.batchId, row.id));
      return { cancelled: true };
    });
  }

  async function cancelBatch(identity: AnchorOperator, batchId: string) {
    requireOperator(identity);
    return cancelOrFailPrepared(batchId);
  }

  async function reconcileBatch(identity: AnchorOperator | null, batchId: string, requireOp = true) {
    if (requireOp) {
      if (!identity) throw new SocialFailure(401, "AUTH_REQUIRED", "Sign in as operator to reconcile.");
      requireOperator(identity);
    }
    const provider = requireChain();
    const [snapshot] = await db.select().from(anchorBatches).where(eq(anchorBatches.id, batchId));
    if (!snapshot) throw new SocialFailure(404, "BATCH_NOT_FOUND", "No such anchor batch.");

    if ((snapshot.status === "prepared" || snapshot.status === "awaiting_approval") && snapshot.expiresAt && snapshot.expiresAt <= new Date()) {
      await cancelOrFailPrepared(snapshot.id);
      const [after] = await db.select().from(anchorBatches).where(eq(anchorBatches.id, batchId));
      return { batch: presentBatch(after!, confirmationDepth) };
    }

    if (!SUBMITTED_STATUSES.includes(snapshot.status) || !snapshot.anchorTransactionHash || !snapshot.anchorSignerCredential) {
      return { batch: presentBatch(snapshot, confirmationDepth) };
    }

    const [observed, tip] = await Promise.all([
      provider.transactionWithMetadata(snapshot.anchorTransactionHash),
      provider.tip(),
    ]);
    const canonicalBlock = observed ? await provider.canonicalBlock(observed.blockHeight) : null;
    const check = verifyAnchorChainEvidence({
      batch: {
        ...snapshot,
        anchorTransactionHash: snapshot.anchorTransactionHash,
        anchorSignerCredential: snapshot.anchorSignerCredential,
      },
      chainTx: observed,
      canonicalBlock,
      tip,
      confirmationDepth,
      allowedOperators: operatorCredentials,
    });

    return db.transaction(async (tx) => {
      const [row] = await tx.select().from(anchorBatches).where(eq(anchorBatches.id, batchId)).for("update");
      if (!row) throw new SocialFailure(404, "BATCH_NOT_FOUND", "No such anchor batch.");
      if (row.reconcileVersion !== snapshot.reconcileVersion || !SUBMITTED_STATUSES.includes(row.status)) {
        return { batch: presentBatch(row, confirmationDepth) };
      }

      let nextStatus: AnchorBatchStatus = row.status;
      if (check.matched) {
        nextStatus = check.canonicalConfirmed ? "confirmed" : "included";
      } else if (observed || row.status === "included" || row.status === "confirmed" || row.status === "reconciliation_required") {
        nextStatus = "reconciliation_required";
      } else if (row.expiresSlot && tip.slot > row.expiresSlot + 120) {
        nextStatus = "failed";
      }

      const now = new Date();
      if (nextStatus === "failed") {
        await tx.update(anchorBatchEvents).set({ active: false }).where(eq(anchorBatchEvents.batchId, row.id));
      }

      const [updated] = await tx
        .update(anchorBatches)
        .set({
          status: nextStatus,
          confirmations: check.confirmations,
          reconcileVersion: row.reconcileVersion + 1,
          blockHeight: check.blockHeight ?? row.blockHeight,
          blockHash: check.blockHash ?? row.blockHash,
          confirmedAt: nextStatus === "confirmed" ? (row.confirmedAt ?? now) : null,
        })
        .where(eq(anchorBatches.id, row.id))
        .returning();

      return { batch: presentBatch(updated, confirmationDepth) };
    });
  }

  async function listBatches(limit = 20) {
    const rows = await db
      .select()
      .from(anchorBatches)
      .where(and(
        eq(anchorBatches.networkScope, ANCHOR_NETWORK),
        inArray(anchorBatches.status, ["submitted", "included", "confirmed", "reconciliation_required", "submission_uncertain"]),
      ))
      .orderBy(desc(anchorBatches.createdAt), desc(anchorBatches.id))
      .limit(Math.min(Math.max(1, limit), 50));
    return { batches: rows.map((row) => presentBatch(row, confirmationDepth)) };
  }

  async function getBatch(batchId: string) {
    const [row] = await db.select().from(anchorBatches).where(eq(anchorBatches.id, batchId));
    if (!row) throw new SocialFailure(404, "BATCH_NOT_FOUND", "No such anchor batch.");
    return { batch: presentBatch(row, confirmationDepth) };
  }

  async function getBatchManifest(batchId: string) {
    const [row] = await db.select().from(anchorBatches).where(eq(anchorBatches.id, batchId));
    if (!row) throw new SocialFailure(404, "BATCH_NOT_FOUND", "No such anchor batch.");
    const leaves = await db
      .select({
        index: anchorBatchEvents.leafIndex,
        eventId: anchorBatchEvents.eventId,
        leafHash: anchorBatchEvents.leafHash,
      })
      .from(anchorBatchEvents)
      .where(eq(anchorBatchEvents.batchId, row.id))
      .orderBy(anchorBatchEvents.leafIndex);

    const tree = buildMerkleTree(leaves.map((l) => l.eventId));
    const { manifest } = buildBatchManifest({
      batchId: row.id,
      previousBatchRoot: row.previousBatchRoot,
      tree,
    });
    return { manifest };
  }

  async function isEventContentDisclosed(eventType: string, payload: Record<string, unknown>, eventId: string): Promise<{
    disclosed: boolean;
    publicationId: string | null;
    publicationVersion: number | null;
    isLatestVisibleVersion: boolean | null;
  }> {
    const pubId = typeof payload.publicationId === "string" ? payload.publicationId : null;
    if (!pubId) {
      // Edge events (e.g. follow) do not carry deleted publication content; follow edges are public profile IDs.
      return { disclosed: true, publicationId: null, publicationVersion: null, isLatestVisibleVersion: null };
    }
    const [pub] = await db.select().from(publications).where(eq(publications.id, pubId));
    if (!pub || pub.visibility !== "public" || pub.status !== "active") {
      return { disclosed: false, publicationId: pubId, publicationVersion: null, isLatestVisibleVersion: false };
    }
    const [ver] = await db
      .select({ version: publicationVersions.version })
      .from(publicationVersions)
      .where(eq(publicationVersions.eventId, eventId))
      .limit(1);
    if (ver) {
      const isLatest = ver.version === pub.currentVersion;
      // Only expose full canonical signed event text for the current visible active version.
      return {
        disclosed: isLatest,
        publicationId: pubId,
        publicationVersion: ver.version,
        isLatestVisibleVersion: isLatest,
      };
    }
    // Engagement or quote referencing a publication
    if (eventType === "publication.quote" || eventType.startsWith("reaction.") || eventType.startsWith("repost.")) {
      return { disclosed: true, publicationId: pubId, publicationVersion: pub.currentVersion, isLatestVisibleVersion: true };
    }
    return { disclosed: false, publicationId: pubId, publicationVersion: null, isLatestVisibleVersion: null };
  }

  async function verifyEventById(eventId: string, opts: { refreshOnchain?: boolean } = {}): Promise<EventVerificationView> {
    const [eventRow] = await db.select().from(socialEvents).where(eq(socialEvents.id, eventId));
    if (!eventRow) throw new SocialFailure(404, "EVENT_NOT_FOUND", "No such signed social event.");
    const [delegationRow] = await db.select().from(delegations).where(eq(delegations.id, eventRow.delegationId));
    if (!delegationRow) throw new SocialFailure(404, "DELEGATION_NOT_FOUND", "Delegation record unavailable.");

    const decoded = decodeSignedEvent({ canonical: eventRow.canonical, signature: eventRow.signature });
    const delegationValid = Boolean(
      verifyDelegationCertificate(
        delegationRow.claims,
        { signature: delegationRow.walletSignature, key: delegationRow.walletKey },
        delegationRow.possession,
      ),
    );
    const eventSigValid = Boolean(
      decoded &&
      decoded.eventId === eventRow.id &&
      verifySocialEvent(decoded, delegationRow.claims, {
        actor: delegationRow.profileId,
        origin: delegationRow.claims.origin,
        environment: delegationRow.claims.environment,
      }),
    );
    const delegationActive = delegationIsActive(delegationRow.claims, delegationRow.revokedAt, new Date());

    const payload = (decoded?.envelope.payload ?? {}) as Record<string, unknown>;
    const eventType = decoded?.envelope.type ?? "";
    const visibility = await isEventContentDisclosed(eventType, payload, eventRow.id);

    const [membership] = await db
      .select()
      .from(anchorBatchEvents)
      .where(and(eq(anchorBatchEvents.eventId, eventRow.id), eq(anchorBatchEvents.active, true)))
      .limit(1);

    let batchRow: BatchRow | null = null;
    if (membership) {
      const [found] = await db.select().from(anchorBatches).where(eq(anchorBatches.id, membership.batchId));
      batchRow = found ?? null;
    }

    let proof = null;
    let merkleInclusionValid: boolean | null = null;
    let anchorConfirmedOnchain: boolean | null = null;
    let onchainMetadataVerified: boolean | null = null;

    if (batchRow && membership) {
      const leaves = await db
        .select({ eventId: anchorBatchEvents.eventId })
        .from(anchorBatchEvents)
        .where(eq(anchorBatchEvents.batchId, batchRow.id))
        .orderBy(anchorBatchEvents.leafIndex);
      const tree = buildMerkleTree(leaves.map((l) => l.eventId));
      proof = generateMerkleProof(tree, membership.leafIndex, {
        batchId: batchRow.id,
        transactionHash: batchRow.anchorTransactionHash,
      });
      merkleInclusionValid = verifyMerkleProof(proof, {
        expectedRoot: batchRow.merkleRoot,
        canonicalEvent: visibility.disclosed ? eventRow.canonical : undefined,
      }).valid;

      if (
        opts.refreshOnchain &&
        chain &&
        batchRow.anchorTransactionHash &&
        batchRow.anchorSignerCredential &&
        SUBMITTED_STATUSES.includes(batchRow.status)
      ) {
        try {
          const observed = await chain.transactionWithMetadata(batchRow.anchorTransactionHash);
          const block = observed ? await chain.canonicalBlock(observed.blockHeight) : null;
          const tip = await chain.tip();
          const check = verifyAnchorChainEvidence({
            batch: {
              ...batchRow,
              anchorTransactionHash: batchRow.anchorTransactionHash,
              anchorSignerCredential: batchRow.anchorSignerCredential,
            },
            chainTx: observed,
            canonicalBlock: block,
            tip,
            confirmationDepth,
            allowedOperators: operatorCredentials,
          });
          onchainMetadataVerified = check.matched;
          anchorConfirmedOnchain = check.matched && check.canonicalConfirmed;
        } catch {
          onchainMetadataVerified = null;
          anchorConfirmedOnchain = null;
        }
      } else {
        onchainMetadataVerified = batchRow.status === "confirmed" || batchRow.status === "included";
        anchorConfirmedOnchain = batchRow.status === "confirmed";
      }
    }

    let overallStatus: EventVerificationView["overallStatus"] = "awaiting_anchor";
    if (!eventSigValid || !delegationValid) {
      overallStatus = "failed";
    } else if (!batchRow) {
      overallStatus = EXPORTABLE_TYPE_SET.has(eventType) ? "awaiting_anchor" : "signed";
    } else if (batchRow.status === "reconciliation_required" || batchRow.status === "failed") {
      overallStatus = "failed";
    } else if (batchRow.status === "confirmed" && merkleInclusionValid && anchorConfirmedOnchain) {
      overallStatus = "anchored";
    } else if (batchRow.status === "confirmed" && anchorConfirmedOnchain === null) {
      overallStatus = "unavailable";
    } else {
      overallStatus = "pending";
    }

    return {
      eventId: eventRow.id,
      publicationId: visibility.publicationId,
      publicationVersion: visibility.publicationVersion,
      isLatestVisibleVersion: visibility.isLatestVisibleVersion,
      contentDisclosed: visibility.disclosed,
      commitmentOnly: !visibility.disclosed,
      overallStatus,
      checks: {
        eventSignatureValid: eventSigValid,
        delegationCertificateValid: delegationValid,
        delegationCurrentlyActive: delegationActive,
        delegationRevokedAt: delegationRow.revokedAt?.toISOString() ?? null,
        merkleInclusionValid,
        anchorConfirmedOnchain,
        onchainMetadataVerified,
      },
      limitations: STANDARD_LIMITATIONS,
      proof,
      batch: batchRow ? presentBatch(batchRow, confirmationDepth) : null,
      ...(visibility.disclosed
        ? {
            publicEvent: {
              canonical: eventRow.canonical,
              signature: eventRow.signature,
              publicKey: delegationRow.publicKey,
              delegationId: delegationRow.id,
              acceptedAt: eventRow.acceptedAt.toISOString(),
            },
          }
        : {}),
    };
  }

  async function verifyPublicationCurrentVersion(publicationId: string, opts: { refreshOnchain?: boolean } = {}) {
    const [pub] = await db.select().from(publications).where(eq(publications.id, publicationId));
    if (!pub || pub.visibility !== "public" || pub.status !== "active") {
      throw new SocialFailure(404, "PUBLICATION_NOT_FOUND", "No active public publication found.");
    }
    const [ver] = await db
      .select({ eventId: publicationVersions.eventId })
      .from(publicationVersions)
      .where(and(eq(publicationVersions.publicationId, pub.id), eq(publicationVersions.version, pub.currentVersion)))
      .limit(1);
    if (!ver) throw new SocialFailure(404, "EVENT_NOT_FOUND", "No signed event found for this publication version.");
    return verifyEventById(ver.eventId, opts);
  }

  async function verifySubmittedProof(input: unknown) {
    const local = verifyMerkleProof(input);
    if (!local.valid || !local.computedRoot) {
      return {
        mathValid: false,
        canonicalMatchesEventId: local.canonicalMatchesEventId,
        computedLeafHash: local.computedLeafHash,
        computedRoot: local.computedRoot,
        onchainVerified: false,
        batchStatus: null as AnchorBatchStatus | null,
        transactionHash: null as string | null,
        error: local.error,
      };
    }

    const proof = input as { batchId: string; merkleRoot: string; eventCount: number; transactionHash?: string | null };
    const [batch] = await db.select().from(anchorBatches).where(eq(anchorBatches.id, proof.batchId));
    if (!batch) {
      return {
        mathValid: true,
        canonicalMatchesEventId: local.canonicalMatchesEventId,
        computedLeafHash: local.computedLeafHash,
        computedRoot: local.computedRoot,
        onchainVerified: false,
        batchStatus: null,
        transactionHash: proof.transactionHash ?? null,
        error: "Proof math is valid, but no matching Kalki batch record was found on this server.",
      };
    }
    if (batch.merkleRoot !== local.computedRoot || batch.eventCount !== proof.eventCount) {
      return {
        mathValid: false,
        canonicalMatchesEventId: local.canonicalMatchesEventId,
        computedLeafHash: local.computedLeafHash,
        computedRoot: local.computedRoot,
        onchainVerified: false,
        batchStatus: batch.status,
        transactionHash: batch.anchorTransactionHash,
        error: "Proof root or event count does not match the canonical batch record.",
      };
    }

    let onchainVerified = false;
    let chainError: string | null = null;
    if (chain && batch.anchorTransactionHash && batch.anchorSignerCredential) {
      try {
        const observed = await chain.transactionWithMetadata(batch.anchorTransactionHash);
        const block = observed ? await chain.canonicalBlock(observed.blockHeight) : null;
        const tip = await chain.tip();
        const check = verifyAnchorChainEvidence({
          batch: {
            ...batch,
            anchorTransactionHash: batch.anchorTransactionHash,
            anchorSignerCredential: batch.anchorSignerCredential,
          },
          chainTx: observed,
          canonicalBlock: block,
          tip,
          confirmationDepth,
          allowedOperators: operatorCredentials,
        });
        onchainVerified = check.matched && check.canonicalConfirmed;
        if (!onchainVerified) chainError = check.reason ?? "Pending confirmation threshold.";
      } catch {
        chainError = "Cardano Preprod provider unavailable to confirm on-chain inclusion.";
      }
    } else {
      chainError = batch.status === "confirmed"
        ? "Server Preprod provider unconfigured; live chain re-check unavailable."
        : "Batch is not yet confirmed on Cardano Preprod.";
    }

    return {
      mathValid: true,
      canonicalMatchesEventId: local.canonicalMatchesEventId,
      computedLeafHash: local.computedLeafHash,
      computedRoot: local.computedRoot,
      onchainVerified,
      batchStatus: batch.status,
      transactionHash: batch.anchorTransactionHash,
      error: chainError,
    };
  }

  return {
    operatorStatus,
    prepareBatch,
    bindBatch,
    reserveBatch,
    markBatchSubmitted,
    cancelBatch,
    reconcileBatch,
    listBatches,
    getBatch,
    getBatchManifest,
    verifyEventById,
    verifyPublicationCurrentVersion,
    verifySubmittedProof,
  };
}

export async function publicationAnchorMap(
  db: AuthDatabase,
  publicationIds: readonly string[],
): Promise<Map<string, { eventId: string; status: PublicationAnchorBadge; batchId: string | null; transactionHash: string | null }>> {
  const result = new Map<string, { eventId: string; status: PublicationAnchorBadge; batchId: string | null; transactionHash: string | null }>();
  if (!publicationIds.length) return result;
  const rows = await db
    .select({
      publicationId: publications.id,
      eventId: publicationVersions.eventId,
      batchId: anchorBatches.id,
      batchStatus: anchorBatches.status,
      txHash: anchorBatches.anchorTransactionHash,
    })
    .from(publications)
    .innerJoin(
      publicationVersions,
      and(
        eq(publicationVersions.publicationId, publications.id),
        eq(publicationVersions.version, publications.currentVersion),
      ),
    )
    .leftJoin(
      anchorBatchEvents,
      and(eq(anchorBatchEvents.eventId, publicationVersions.eventId), eq(anchorBatchEvents.active, true)),
    )
    .leftJoin(anchorBatches, eq(anchorBatches.id, anchorBatchEvents.batchId))
    .where(and(inArray(publications.id, [...publicationIds]), eq(publications.status, "active")));

  for (const row of rows) {
    let status: PublicationAnchorBadge = "awaiting_anchor";
    if (row.batchStatus === "confirmed") status = "anchored";
    else if (row.batchStatus && ["prepared", "awaiting_approval", "submission_uncertain", "submitted", "included", "reconciliation_required"].includes(row.batchStatus)) {
      status = "pending";
    }
    result.set(row.publicationId, {
      eventId: row.eventId,
      status,
      batchId: row.batchId ?? null,
      transactionHash: row.txHash ?? null,
    });
  }
  return result;
}
