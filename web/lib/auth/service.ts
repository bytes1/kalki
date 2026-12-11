import "server-only";
import { and, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { getDatabase } from "@/db";
import { authChallenges, sessions, users, wallets } from "@/db/schema";
import { readAuthEnvironment } from "@/lib/env/server";
import { verifyWalletSignature } from "@/lib/cardano/signatures";
import type { verificationRequest, WalletSession } from "./contracts";
import type { z } from "zod";
import {
  digest, invalidChallenge, isOpaqueToken, opaqueToken, prepareChallenge, validateChallenge,
  type AuthEnvironment,
} from "./challenge";
import { AuthFailure } from "./errors";
import { rateLimit, type AuthDatabase } from "./rate-limit";

type Verification = z.infer<typeof verificationRequest>;

export function createAuthService(db: AuthDatabase, config: AuthEnvironment) {
  async function createChallenge(address: string, binding: string) {
    const challenge = prepareChallenge(address, binding, config);
    await rateLimit(db, "issue:site:" + config.scope, 240, 60);
    await rateLimit(db, "issue:browser:" + challenge.browserBindingHash, 20, 300);
    await rateLimit(db, "issue:credential:" + config.scope + ":" + challenge.expectedCredentialHash, 10, 300);
    await db.transaction(async (tx) => {
      await tx.insert(authChallenges).values(challenge);
      // Remove limited batches of old records without a separate scheduled service.
      await tx.execute(sql`
      delete from auth_challenges where id in (
        select id from auth_challenges where expires_at < now() - interval '1 day'
        order by expires_at limit 100 for update skip locked
      )
      `);
      await tx.execute(sql`
      delete from auth_rate_limits where (key, window_start) in (
        select key, window_start from auth_rate_limits where expires_at < now() - interval '10 minutes'
        order by expires_at limit 100 for update skip locked
      )
      `);
    });

    return {
      id: challenge.id, message: challenge.message,
      address: challenge.expectedAddress, expiresAt: challenge.expiresAt.toISOString(),
    };
  }

  async function verify(input: Verification, binding: string | undefined, priorToken?: string) {
    await rateLimit(db, "verify:site:" + config.scope, 400, 60);
    if (!isOpaqueToken(binding)) throw invalidChallenge();
    await rateLimit(db, "verify:browser:" + digest(binding), 30, 300);
    const [candidate] = await db.select().from(authChallenges).where(eq(authChallenges.id, input.challengeId));
    const { row, address } = validateChallenge(candidate, binding, config);
    await rateLimit(db, "verify:challenge:" + row.id, 8, 300);
    if (!verifyWalletSignature(input, row.message, address)) {
      throw new AuthFailure(401, "SIGNATURE_INVALID", "The wallet signature did not match this sign-in request.");
    }

    const token = opaqueToken();
    const walletProvider = input.walletProvider?.toLowerCase() ?? null;
    const identity = await db.transaction(async (tx) => {
      const [consumed] = await tx.update(authChallenges).set({ consumedAt: sql`clock_timestamp()` })
        .where(and(
          eq(authChallenges.id, row.id), eq(authChallenges.browserBindingHash, row.browserBindingHash),
          isNull(authChallenges.consumedAt), gt(authChallenges.expiresAt, sql`clock_timestamp()`),
        )).returning({ id: authChallenges.id });
      if (!consumed) throw invalidChallenge();

      // Serialize first login per verified credential, including requests with different challenges.
      const identityLock = "kalki.wallet:" + config.scope + ":" + row.expectedCredentialType + ":" + row.expectedCredentialHash;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${identityLock}, 0))`);
      const [existing] = await tx.select({ wallet: wallets, status: users.status })
        .from(wallets).innerJoin(users, eq(wallets.userId, users.id))
        .where(and(
          eq(wallets.networkScope, config.scope), eq(wallets.credentialType, row.expectedCredentialType),
          eq(wallets.credentialHash, row.expectedCredentialHash),
        )).for("update", { of: users });

      if (existing && existing.status !== "active") {
        throw new AuthFailure(403, "ACCOUNT_UNAVAILABLE", "This Kalki account cannot sign in.");
      }

      const now = new Date();
      const profile = {
        verifiedAddress: address.address, walletProvider,
        paymentAddress: address.kind === "payment" ? address.address : null,
        stakeAddress: address.kind === "stake" ? address.address : null,
        verifiedAt: now, updatedAt: now,
      };
      let wallet = existing?.wallet;
      if (wallet) {
        const [updated] = await tx.update(wallets).set(profile).where(eq(wallets.id, wallet.id)).returning();
        wallet = updated;
        await tx.update(users).set({ lastLoginAt: now, updatedAt: now }).where(eq(users.id, wallet.userId));
      } else {
        const [user] = await tx.insert(users).values({ lastLoginAt: now }).returning({ id: users.id });
        const [created] = await tx.insert(wallets).values({
          ...profile, userId: user.id, credentialType: row.expectedCredentialType,
          credentialHash: row.expectedCredentialHash, networkScope: config.scope,
        }).returning();
        wallet = created;
      }

      if (isOpaqueToken(priorToken)) {
        await tx.update(sessions).set({ revokedAt: now })
          .where(and(eq(sessions.tokenHash, digest(priorToken)), isNull(sessions.revokedAt)));
      }
      const expiresAt = new Date(now.getTime() + config.sessionTtl * 1000);
      await tx.insert(sessions).values({
        userId: wallet.userId, walletId: wallet.id, tokenHash: digest(token),
        createdAt: now, lastSeenAt: now, expiresAt,
      });
      return {
        verifiedAddress: wallet.verifiedAddress, credentialType: wallet.credentialType,
        networkScope: wallet.networkScope, walletProvider: wallet.walletProvider,
        expiresAt: expiresAt.toISOString(),
      } satisfies WalletSession;
    });

    return { token, session: identity };
  }

  async function lookup(token: string | undefined) {
    if (!isOpaqueToken(token)) return null;
    const [active] = await db.select({
      sessionId: sessions.id, userId: users.id, walletId: wallets.id,
      verifiedAddress: wallets.verifiedAddress, credentialType: wallets.credentialType,
      networkScope: wallets.networkScope, walletProvider: wallets.walletProvider,
      expiresAt: sessions.expiresAt, lastSeenAt: sessions.lastSeenAt,
    }).from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .innerJoin(wallets, eq(wallets.id, sessions.walletId))
      .where(and(
        eq(sessions.tokenHash, digest(token)), isNull(sessions.revokedAt),
        gt(sessions.expiresAt, sql`now()`), eq(users.status, "active"), eq(wallets.networkScope, config.scope),
      ));
    if (!active) return null;

    const now = new Date();
    const seenBefore = new Date(now.getTime() - 300_000);
    if (active.lastSeenAt <= seenBefore) {
      await db.update(sessions).set({ lastSeenAt: now })
        .where(and(eq(sessions.id, active.sessionId), lte(sessions.lastSeenAt, seenBefore), isNull(sessions.revokedAt)));
    }
    return active;
  }

  async function logout(token: string | undefined) {
    if (!isOpaqueToken(token)) return;
    await db.update(sessions).set({ revokedAt: sql`now()` })
      .where(and(eq(sessions.tokenHash, digest(token)), isNull(sessions.revokedAt)));
  }

  return { createChallenge, verify, lookup, logout };
}

export function authService(config = readAuthEnvironment()) {
  return createAuthService(getDatabase(), config);
}

type Identity = NonNullable<Awaited<ReturnType<ReturnType<typeof createAuthService>["lookup"]>>>;

export function publicSession(identity: Identity): WalletSession {
  return {
    verifiedAddress: identity.verifiedAddress, credentialType: identity.credentialType,
    networkScope: identity.networkScope, walletProvider: identity.walletProvider,
    expiresAt: identity.expiresAt.toISOString(),
  };
}
