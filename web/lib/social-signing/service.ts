import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { delegationChallenges, delegations, profiles, socialEvents, socialOutbox } from "@/db/schema";
import type { AuthEnvironment } from "@/lib/auth/challenge";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { parseCardanoAddress } from "@/lib/cardano/address";
import { applyPublicationEvent } from "@/lib/publications/projection";
import { applyEdgeEvent, isEdgeEvent } from "@/lib/social-graph/projection";
import {
  handleFormat, normalizeHandle, profileUpdateScope, socialVersion,
  type AuthorizedDevice, type DelegationChallenge, type DelegationClaims, type EventReceipt,
  type PublicProfile, type completeDelegationInput, type issueDelegationInput, type registrationInput,
} from "./contracts";
import { decodeSignedEvent, delegationIsActive, verifyDelegationCertificate, verifySocialEvent } from "./verify";
import type { z } from "zod";
import { SocialFailure } from "./errors";
export { SocialFailure } from "./errors";

type Identity = { userId: string; sessionId: string; verifiedAddress: string };
type Context = Pick<AuthEnvironment, "scope" | "origin">;
const challengeTtl = 5 * 60_000;
const delegationTtl = 7 * 86_400_000;

function invalidChallenge() {
  return new SocialFailure(409, "CHALLENGE_INVALID", "This device request expired or was already used. Start again.");
}

function deviceConflict() {
  return new SocialFailure(409, "DEVICE_CHANGED", "This device authorization changed. Refresh the devices and try again.");
}

function presentProfile(row: typeof profiles.$inferSelect): PublicProfile {
  const { id, handle, displayName, bio, website, createdAt, updatedAt } = row;
  return { id, handle, displayName, bio, website, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
}

function presentDevice(row: typeof delegations.$inferSelect, active: boolean): AuthorizedDevice {
  const { id, deviceId, label, publicKey, claims, expiresAt, revokedAt, lastSequence } = row;
  return {
    id, deviceId, label, publicKey, scopes: claims.scopes, expiresAt: expiresAt.toISOString(),
    revokedAt: revokedAt?.toISOString() ?? null, active, lastSequence: String(lastSequence),
  };
}

export async function findPublicProfile(db: AuthDatabase, input: string) {
  const handle = handleFormat.safeParse(normalizeHandle(input));
  if (!handle.success) return null;
  const [row] = await db.select().from(profiles).where(eq(profiles.handle, handle.data));
  return row ? presentProfile(row) : null;
}

export function socialService(db: AuthDatabase, config: Context) {
  async function findOwnProfile(userId: string) {
    const [row] = await db.select().from(profiles).where(eq(profiles.userId, userId));
    return row;
  }

  async function requireProfile(userId: string) {
    const row = await findOwnProfile(userId);
    if (!row) throw new SocialFailure(409, "PROFILE_REQUIRED", "Create your Kalki profile first.");
    return row;
  }

  async function ownProfile(userId: string) {
    const row = await findOwnProfile(userId);
    return row ? presentProfile(row) : null;
  }

  async function register(userId: string, fields: z.infer<typeof registrationInput>) {
    const [created] = await db.insert(profiles).values({ ...fields, userId }).onConflictDoNothing().returning();
    if (created) return presentProfile(created);
    if (await findOwnProfile(userId)) {
      throw new SocialFailure(409, "PROFILE_EXISTS", "This account already has a public profile.");
    }
    throw new SocialFailure(409, "HANDLE_TAKEN", "This username is already taken.");
  }

  async function listDevices(userId: string) {
    const profile = await findOwnProfile(userId);
    if (!profile) return [];
    const rows = await db.select({
      device: delegations,
      active: sql<boolean>`${delegations.expiresAt} > clock_timestamp()`,
    }).from(delegations).where(and(
      eq(delegations.profileId, profile.id), isNull(delegations.revokedAt),
      eq(sql<string>`${delegations.claims}->>'origin'`, config.origin),
      eq(sql<string>`${delegations.claims}->>'environment'`, config.scope),
    )).orderBy(desc(delegations.expiresAt));
    return rows.map(({ device, active }) => presentDevice(device, active));
  }

  async function issue(identity: Identity, input: z.infer<typeof issueDelegationInput>): Promise<DelegationChallenge> {
    const profile = await requireProfile(identity.userId);
    const address = parseCardanoAddress(identity.verifiedAddress);
    if (!address?.credentialHash || address.networkId !== 0) {
      throw new SocialFailure(409, "WALLET_REQUIRED", "Sign in again with your Cardano wallet.");
    }

    const [current] = await db.select({ id: delegations.id }).from(delegations).where(and(
      eq(delegations.profileId, profile.id), eq(delegations.deviceId, input.deviceId), isNull(delegations.revokedAt),
    ));
    if ((current?.id ?? null) !== input.replaces) throw deviceConflict();

    const now = Date.now();
    const expiresAt = new Date(now + challengeTtl);
    const claims: DelegationClaims = {
      version: socialVersion, domain: "kalki.social.delegation.v1", id: randomUUID(), actor: profile.id,
      origin: config.origin, environment: config.scope, address: address.address,
      credentialType: address.kind, credentialHash: address.credentialHash,
      publicKey: input.publicKey, scopes: input.scopes ?? [profileUpdateScope],
      notBefore: new Date(now).toISOString(), expiresAt: new Date(now + delegationTtl).toISOString(), replaces: input.replaces,
    };
    await db.transaction(async (tx) => {
      await tx.insert(delegationChallenges).values({
        id: claims.id, sessionId: identity.sessionId, profileId: profile.id,
        deviceId: input.deviceId, label: input.label, claims, expiresAt,
      });
      await tx.execute(sql`
        delete from delegation_challenges where id in (
          select id from delegation_challenges where expires_at < now() - interval '1 day'
          order by expires_at limit 100 for update skip locked
        )
      `);
    });
    return { claims, challengeExpiresAt: expiresAt.toISOString() };
  }

  async function complete(identity: Identity, input: z.infer<typeof completeDelegationInput>) {
    const profile = await requireProfile(identity.userId);
    const ownership = and(
      eq(delegationChallenges.id, input.challengeId), eq(delegationChallenges.sessionId, identity.sessionId),
      eq(delegationChallenges.profileId, profile.id), isNull(delegationChallenges.consumedAt),
      gt(delegationChallenges.expiresAt, sql`clock_timestamp()`),
    );
    const [challenge] = await db.select().from(delegationChallenges).where(ownership);
    if (!challenge) throw invalidChallenge();

    const claims = verifyDelegationCertificate(challenge.claims, input, input.possession);
    if (!claims || claims.id !== challenge.id || claims.actor !== profile.id ||
      claims.origin !== config.origin || claims.environment !== config.scope || claims.address !== identity.verifiedAddress) {
      throw new SocialFailure(403, "PROOF_INVALID", "The wallet signature or device proof did not match this authorization.");
    }

    return db.transaction(async (tx) => {
      const deviceLock = "kalki.social.device:" + profile.id + ":" + challenge.deviceId;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${deviceLock}, 0))`);
      const [current] = await tx.select().from(delegations).where(and(
        eq(delegations.profileId, profile.id), eq(delegations.deviceId, challenge.deviceId), isNull(delegations.revokedAt),
      )).for("update");
      const [consumed] = await tx.update(delegationChallenges).set({ consumedAt: sql`clock_timestamp()` })
        .where(ownership).returning({ id: delegationChallenges.id });
      if (!consumed) throw invalidChallenge();
      if ((current?.id ?? null) !== claims.replaces) throw deviceConflict();
      if (current) {
        await tx.update(delegations).set({ revokedAt: sql`clock_timestamp()` }).where(eq(delegations.id, current.id));
      }
      const [created] = await tx.insert(delegations).values({
        id: claims.id, profileId: profile.id, deviceId: challenge.deviceId, label: challenge.label,
        publicKey: claims.publicKey, claims, walletSignature: input.signature.toLowerCase(),
        walletKey: input.key.toLowerCase(), possession: input.possession, expiresAt: new Date(claims.expiresAt),
      }).onConflictDoNothing().returning();
      if (!created) throw new SocialFailure(409, "KEY_IN_USE", "Generate a new key to authorize this device.");
      return presentDevice(created, true);
    });
  }

  async function revoke(userId: string, id: string) {
    const profile = await requireProfile(userId);
    const owned = and(
      eq(delegations.id, id), eq(delegations.profileId, profile.id),
      eq(sql<string>`${delegations.claims}->>'origin'`, config.origin),
      eq(sql<string>`${delegations.claims}->>'environment'`, config.scope),
    );
    const [row] = await db.update(delegations).set({ revokedAt: sql`coalesce(${delegations.revokedAt}, clock_timestamp())` })
      .where(owned).returning();
    if (!row) throw new SocialFailure(404, "DEVICE_NOT_FOUND", "No such authorized device.");
    return presentDevice(row, false);
  }

  async function publicRevocation(id: string) {
    const [row] = await db.select({
      id: delegations.id, actor: delegations.profileId, revokedAt: delegations.revokedAt,
    }).from(delegations).where(and(
      eq(delegations.id, id), eq(sql<string>`${delegations.claims}->>'origin'`, config.origin),
      eq(sql<string>`${delegations.claims}->>'environment'`, config.scope),
    ));
    if (!row?.revokedAt) return null;
    return { delegationId: row.id, actor: row.actor, environment: config.scope, revokedAt: row.revokedAt.toISOString() };
  }

  async function ingest(userId: string, input: unknown): Promise<EventReceipt & { duplicate: boolean }> {
    const event = decodeSignedEvent(input);
    if (!event) throw new SocialFailure(400, "EVENT_INVALID", "The signed event has an invalid or unsupported format.");
    const profile = await requireProfile(userId);
    const { envelope, canonical, signature, eventId } = event;
    const sequence = BigInt(envelope.seq);
    return db.transaction(async (tx) => {
      const [device] = await tx.select().from(delegations).where(and(
        eq(delegations.id, envelope.delegationId), eq(delegations.profileId, profile.id),
      )).for("update");
      if (!device || !verifySocialEvent(event, device.claims, {
        actor: profile.id, origin: config.origin, environment: config.scope,
      })) throw new SocialFailure(403, "EVENT_UNAUTHORIZED", "This device signature does not authorize the requested action.");

      // A retry of an accepted event returns its receipt without applying it again.
      const [existing] = await tx.select().from(socialEvents).where(eq(socialEvents.id, eventId));
      if (existing) return { eventId, acceptedAt: existing.acceptedAt.toISOString(), changed: existing.projectionChanged, duplicate: true };

      // Serialize projection changes from different devices before taking the acceptance time.
      await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, profile.id)).for("no key update");
      async function authorizedTime() {
        const [{ epoch_ms }] = (await tx.execute<{ epoch_ms: number }>(
          sql`select floor(extract(epoch from clock_timestamp()) * 1000)::float8 as epoch_ms`,
        )).rows;
        const clock = new Date(epoch_ms);
        if (!delegationIsActive(device.claims, device.revokedAt, clock)) {
          throw new SocialFailure(403, "DEVICE_INACTIVE", "Authorize this device again before signing a new update.");
        }
        return clock;
      }
      const now = await authorizedTime();
      if (sequence !== device.lastSequence + BigInt(1)) {
        throw new SocialFailure(409, "SEQUENCE_CONFLICT", "Another update changed the device sequence. Review your changes and try again.");
      }

      await tx.insert(socialEvents).values({ id: eventId, delegationId: device.id, sequence, canonical, signature, acceptedAt: now });
      let changed = true;
      const context = { userId, profileId: profile.id, eventId, now };
      if (envelope.type === profileUpdateScope) {
        await tx.update(profiles).set({ ...envelope.payload, updatedAt: now }).where(eq(profiles.id, profile.id));
      } else {
        if (isEdgeEvent(envelope)) changed = await applyEdgeEvent(tx, envelope, context);
        else await applyPublicationEvent(tx, envelope, context);
        // Projection locks may have delayed acceptance beyond the original validity check.
        await authorizedTime();
      }
      if (changed) await tx.insert(socialOutbox).values({ eventId, createdAt: now });
      else await tx.update(socialEvents).set({ projectionChanged: false }).where(eq(socialEvents.id, eventId));
      await tx.update(delegations).set({ lastSequence: sequence }).where(eq(delegations.id, device.id));
      return { eventId, acceptedAt: now.toISOString(), changed, duplicate: false };
    });
  }

  return { ownProfile, register, listDevices, issue, complete, revoke, publicRevocation, ingest };
}
