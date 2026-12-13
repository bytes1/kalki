import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { paymentChallenges, paymentDestinations, paymentRequests, profiles, sessions } from "@/db/schema";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import type { requireAuthenticatedUser } from "@/lib/auth/current-user";
import { parseCardanoAddress } from "@/lib/cardano/address";
import { verifyWalletSignature } from "@/lib/cardano/signatures";
import { handleFormat, normalizeHandle } from "@/lib/social-signing/contracts";
import { SocialFailure } from "@/lib/social-signing/errors";
import type { GraphTransaction } from "@/lib/social-graph/policy";
import { paymentAddress, validAmount, type destinationInput, type destinationVerify, type Recipient, type requestInput } from "./contracts";
import type { z } from "zod";

export type PaymentIdentity = Awaited<ReturnType<typeof requireAuthenticatedUser>>;
type DB = AuthDatabase | GraphTransaction;
type Destination = typeof paymentDestinations.$inferSelect;
const notReceiving = () => new SocialFailure(409, "DESTINATION_UNAVAILABLE", "This profile is not receiving Kalki payments.");
const staleDestination = () => new SocialFailure(409, "DESTINATION_CHANGED", "The receiving destination changed. Review a new payment.");
export const expiredRequest = () => new SocialFailure(410, "REQUEST_UNAVAILABLE", "This payment request is no longer available.");

export async function paymentProfile(db: DB, userId: string) {
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId));
  if (!profile) throw new SocialFailure(409, "PROFILE_REQUIRED", "Create a public profile to use social payments.");
  return profile;
}

async function latest(db: DB, profileId: string) {
  return (await db.select().from(paymentDestinations).where(eq(paymentDestinations.profileId, profileId))
    .orderBy(desc(paymentDestinations.version)).limit(1))[0];
}

function revision(row: Destination | undefined) { return row ? row.id + ":" + (row.disabledAt?.toISOString() ?? "active") : "initial"; }

export async function recipientFor(db: DB, profileId: string, destinationId?: string, allowDisabled = false): Promise<Recipient> {
  const [row] = await db.select({
    profileId: profiles.id, handle: profiles.handle, displayName: profiles.displayName,
    destinationId: paymentDestinations.id, address: paymentDestinations.address, version: paymentDestinations.version,
  }).from(paymentDestinations).innerJoin(profiles, eq(profiles.id, paymentDestinations.profileId))
    .where(and(eq(profiles.id, profileId), eq(paymentDestinations.network, "preprod"),
      destinationId ? eq(paymentDestinations.id, destinationId) : undefined, allowDisabled ? undefined : isNull(paymentDestinations.disabledAt))).limit(1);
  if (!row) throw destinationId ? staleDestination() : notReceiving();
  return row;
}

export async function recipientByHandle(db: DB, input: string) {
  const parsed = handleFormat.safeParse(normalizeHandle(input.trim().replace(/^@/, "")));
  if (!parsed.success) throw notReceiving();
  const [row] = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.handle, parsed.data));
  if (!row) throw notReceiving();
  return recipientFor(db, row.id);
}

export async function activeDestination(tx: GraphTransaction, profileId: string, destinationId?: string) {
  const [row] = await tx.select().from(paymentDestinations).where(and(
    eq(paymentDestinations.profileId, profileId), eq(paymentDestinations.network, "preprod"),
    destinationId ? eq(paymentDestinations.id, destinationId) : undefined, isNull(paymentDestinations.disabledAt),
  )).for("share");
  if (!row) throw destinationId ? staleDestination() : notReceiving();
  return row;
}

export async function ownDestination(db: AuthDatabase, identity: PaymentIdentity) {
  const profile = await paymentProfile(db, identity.userId);
  const row = await latest(db, profile.id);
  return { destination: row && !row.disabledAt ? await recipientFor(db, profile.id) : null };
}

export async function issueDestination(db: AuthDatabase, identity: PaymentIdentity, origin: string, input: z.infer<typeof destinationInput>) {
  const profile = await paymentProfile(db, identity.userId);
  const previous = await latest(db, profile.id);
  const address = input.action === "set" ? paymentAddress(input.address) : previous && !previous.disabledAt && paymentAddress(previous.address);
  if (!address) throw new SocialFailure(400, "INVALID_PAYMENT_ADDRESS", "Choose a supported key-controlled Preprod payment address.");
  const id = randomUUID();
  const expiresAt = new Date(Date.now() + 300_000);
  const snapshot = revision(previous);
  const message = [
    input.action === "set" ? "Enable this Kalki receiving address" : "Disable this Kalki receiving address",
    "", "Domain: kalki.destination.v1", "Origin: " + origin, "Network: Cardano Preprod", "Public profile: " + profile.id,
    "Verified account address: " + identity.verifiedAddress, "Receiving address: " + address.address, "Revision: " + snapshot,
    "Challenge: " + id, "Expires: " + expiresAt.toISOString(), "", "This message does not authorize spending.",
  ].join("\n");
  await db.insert(paymentChallenges).values({
    id, sessionId: identity.sessionId, profileId: profile.id, identityAddress: identity.verifiedAddress,
    address: address.address, message, expiresAt, action: input.action, revision: snapshot,
  });
  await db.execute(sql`delete from payment_challenges where id in (
    select id from payment_challenges where expires_at < now() - interval '1 day'
    order by expires_at limit 40 for update skip locked)`);
  return { id, message, address: address.address, identityAddress: identity.verifiedAddress, action: input.action };
}

export async function verifyDestination(db: AuthDatabase, identity: PaymentIdentity, origin: string, proof: z.infer<typeof destinationVerify>) {
  const profile = await paymentProfile(db, identity.userId);
  const binding = and(eq(paymentChallenges.id, proof.id), eq(paymentChallenges.profileId, profile.id),
    eq(paymentChallenges.sessionId, identity.sessionId), eq(paymentChallenges.identityAddress, identity.verifiedAddress),
    gt(paymentChallenges.expiresAt, sql`clock_timestamp()`), isNull(paymentChallenges.consumedAt));
  const [challenge] = await db.select().from(paymentChallenges).where(binding);
  const owner = parseCardanoAddress(identity.verifiedAddress);
  const destination = challenge && paymentAddress(challenge.address);
  if (!challenge || !challenge.message.split("\n").includes("Origin: " + origin) || !owner || owner.networkId !== 0 || !destination ||
    !verifyWalletSignature(proof.identity, challenge.message, owner) ||
    (challenge.action === "set" && !verifyWalletSignature(proof.payment ?? proof.identity, challenge.message, destination))) {
    throw new SocialFailure(403, "DESTINATION_PROOF_INVALID", "Fresh approval from the account key and the receiving payment key is required.");
  }
  return db.transaction(async (tx) => {
    const [session] = await tx.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.id, identity.sessionId),
      eq(sessions.userId, identity.userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, sql`clock_timestamp()`))).for("share");
    if (!session) throw new SocialFailure(401, "SESSION_ENDED", "Sign in again to update receiving settings.");
    await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, profile.id)).for("no key update");
    const previous = await latest(tx, profile.id);
    if (revision(previous) !== challenge.revision) throw staleDestination();
    const [changed] = await tx.update(paymentChallenges).set({ consumedAt: sql`clock_timestamp()` }).where(binding)
      .returning({ id: paymentChallenges.id });
    if (!changed) throw new SocialFailure(409, "CHALLENGE_USED", "The destination challenge expired or was already used.");
    if (previous && !previous.disabledAt) await tx.update(paymentDestinations).set({ disabledAt: sql`clock_timestamp()` })
      .where(and(eq(paymentDestinations.id, previous.id), isNull(paymentDestinations.disabledAt)));
    if (challenge.action === "disable") return { destination: null };
    const [row] = await tx.insert(paymentDestinations).values({
      profileId: profile.id, address: destination.address, credentialHash: destination.credentialHash!,
      version: (previous?.version ?? 0) + 1, evidence: { message: challenge.message, identity: proof.identity, payment: proof.payment ?? proof.identity },
    }).returning();
    return { destination: await recipientFor(tx, profile.id, row.id) };
  });
}

export async function createRequest(db: AuthDatabase, identity: PaymentIdentity, input: z.infer<typeof requestInput>) {
  if (!validAmount(input.asset, input.amount)) throw new SocialFailure(400, "INVALID_AMOUNT", "That quantity exceeds the ADA supply.");
  const profile = await paymentProfile(db, identity.userId);
  return db.transaction(async (tx) => {
    const destination = await activeDestination(tx, profile.id);
    const [request] = await tx.insert(paymentRequests).values({
      creatorProfileId: profile.id, destinationId: destination.id, token: randomBytes(32).toString("base64url"),
      asset: input.asset, amount: input.amount, description: input.description, expiresAt: new Date(Date.now() + input.minutes * 60_000),
    }).returning();
    return presentRequest(tx, request);
  });
}

type RequestRow = typeof paymentRequests.$inferSelect;
async function presentRequest(db: DB, request: RequestRow) {
  return { token: request.token, recipient: await recipientFor(db, request.creatorProfileId, request.destinationId),
    asset: request.asset, amount: request.amount, description: request.description, expiresAt: request.expiresAt.toISOString() };
}
export async function readRequest(db: AuthDatabase, token: string) {
  const [row] = await db.select().from(paymentRequests).where(and(eq(paymentRequests.token, token),
    isNull(paymentRequests.cancelledAt), isNull(paymentRequests.fulfilledAt), gt(paymentRequests.expiresAt, sql`clock_timestamp()`)));
  if (!row) throw expiredRequest();
  return presentRequest(db, row).catch((error: unknown) => {
    if (error instanceof SocialFailure && error.code === "DESTINATION_CHANGED") throw expiredRequest();
    throw error;
  });
}
export async function cancelRequest(db: AuthDatabase, identity: PaymentIdentity, token: string) {
  const profile = await paymentProfile(db, identity.userId);
  const [row] = await db.update(paymentRequests).set({ cancelledAt: sql`coalesce(${paymentRequests.cancelledAt}, clock_timestamp())` })
    .where(and(eq(paymentRequests.creatorProfileId, profile.id), eq(paymentRequests.token, token), isNull(paymentRequests.fulfilledAt)))
    .returning({ id: paymentRequests.id });
  if (!row) throw expiredRequest();
  return { cancelled: true };
}

export function requestAccessible(row: RequestRow, now = new Date()) {
  return !row.cancelledAt && !row.fulfilledAt && row.expiresAt > now;
}
