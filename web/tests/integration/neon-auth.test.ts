import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { loadEnvFile } from "node:process";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "@/db";
import { authChallenges, delegations, sessions, socialEvents, socialOutbox, users, wallets } from "@/db/schema";
import { digest, opaqueToken } from "@/lib/auth/challenge";
import { createAuthService } from "@/lib/auth/service";
import { registrationInput, walletDelegationMessage, type DelegationClaims } from "@/lib/social-signing/contracts";
import { findPublicProfile, socialService } from "@/lib/social-signing/service";
import { walletFixture, testAuthConfig } from "../fixtures/wallet";
import { initialProfile, profileUpdate, socialKeyFixture } from "../fixtures/social";

for (const path of [".env.local", ".env.test.local"]) {
  if (existsSync(path)) loadEnvFile(path);
}

const testUrl = process.env.TEST_DATABASE_URL_UNPOOLED;
const endpoint = (value?: string) => value ? new URL(value).hostname.replace("-pooler.", ".") : null;
let database: ReturnType<typeof createDatabase>;
let auth: ReturnType<typeof createAuthService>;

describe.skipIf(!testUrl)("isolated Neon test branch", () => {
  beforeAll(async () => {
    const target = new URL(testUrl!);
    if (!["postgres:", "postgresql:"].includes(target.protocol) ||
      !target.hostname.endsWith(".neon.tech") || target.hostname.split(".")[0].endsWith("-pooler") ||
      !["require", "verify-full"].includes(target.searchParams.get("sslmode") ?? "") ||
      target.hostname === endpoint(process.env.DATABASE_URL) || target.hostname === endpoint(process.env.DATABASE_URL_UNPOOLED)) {
      throw new Error("Use a direct TLS URL for a dedicated Neon test branch distinct from development.");
    }
    target.searchParams.set("sslmode", "verify-full");
    database = createDatabase(target.toString());
    await migrate(database.db, { migrationsFolder: "./db/migrations" });
    auth = createAuthService(database.db, testAuthConfig);
  });

  afterAll(async () => { await database?.pool.end(); });

  async function attempt(wallet = walletFixture(), binding = opaqueToken()) {
    const challenge = await auth.createChallenge(wallet.address, binding);
    return { wallet, challenge, binding, input: { challengeId: challenge.id, ...wallet.proof(challenge.message) } };
  }

  async function account() {
    const a = await attempt();
    const signedIn = await auth.verify(a.input, a.binding);
    const identity = await auth.lookup(signedIn.token);
    if (!identity) throw new Error("Fixture sign-in did not create a session");
    return { identity, wallet: a.wallet, token: signedIn.token };
  }

  async function profileAccount() {
    const owner = await account();
    const service = socialService(database.db, testAuthConfig);
    const handle = "ada_" + randomUUID().replaceAll("-", "").slice(0, 16);
    const profile = await service.register(owner.identity.userId, { ...initialProfile, handle });
    return { ...owner, profile, service };
  }

  async function candidate(owner: Awaited<ReturnType<typeof profileAccount>>, deviceId = randomUUID(), replaces: string | null = null) {
    const key = socialKeyFixture();
    const { claims } = await owner.service.issue(owner.identity, { deviceId, label: "Fixture browser", publicKey: key.publicKey, replaces });
    const proof = {
      challengeId: claims.id,
      ...owner.wallet.proof(walletDelegationMessage(claims)),
      possession: key.possession(claims),
    };
    return { claims, key, proof, deviceId };
  }

  it("persists exactly one user across concurrent, independent sign-ins and stores hashed tokens", async () => {
    const wallet = walletFixture("stake");
    const [a, b] = await Promise.all([attempt(wallet), attempt(wallet)]);
    const [first, second] = await Promise.all([auth.verify(a.input, a.binding), auth.verify(b.input, b.binding)]);
    const id1 = await auth.lookup(first.token);
    const id2 = await auth.lookup(second.token);
    expect(id1?.userId).toBeTruthy();
    expect(id1?.userId).toBe(id2?.userId);
    const matches = await database.db.select().from(wallets).where(eq(wallets.credentialHash, wallet.hash));
    expect(matches).toHaveLength(1);
    const stored = await database.db.select().from(sessions).where(eq(sessions.walletId, matches[0].id));
    expect(stored.map(({ tokenHash }) => tokenHash)).toEqual(expect.arrayContaining([digest(first.token), digest(second.token)]));
    expect(stored.map(({ tokenHash }) => tokenHash)).not.toContain(first.token);
  });

  it("consumes one valid challenge under concurrent replay and rejects a different browser", async () => {
    const a = await attempt();
    await expect(auth.verify(a.input, opaqueToken())).rejects.toMatchObject({ code: "CHALLENGE_INVALID" });
    const outcomes = await Promise.allSettled([auth.verify(a.input, a.binding), auth.verify(a.input, a.binding)]);
    expect(outcomes.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    await expect(auth.verify(a.input, a.binding)).rejects.toMatchObject({ code: "CHALLENGE_INVALID" });
    const [wallet] = await database.db.select().from(wallets).where(eq(wallets.credentialHash, a.wallet.hash));
    expect(await database.db.select().from(sessions).where(eq(sessions.walletId, wallet.id))).toHaveLength(1);
  });

  it("rejects invalid and expired proofs with no account, and rolls back a failed session insert", async () => {
    const a = await attempt();
    await expect(auth.verify({ ...a.input, ...a.wallet.proof("altered") }, a.binding)).rejects.toMatchObject({ code: "SIGNATURE_INVALID" });
    const failing = createAuthService(database.db, { ...testAuthConfig, sessionTtl: 0 });
    await expect(failing.verify(a.input, a.binding)).rejects.toBeDefined();
    const [row] = await database.db.select().from(authChallenges).where(eq(authChallenges.id, a.challenge.id));
    expect(row.consumedAt).toBeNull();
    expect(await database.db.select().from(wallets).where(eq(wallets.credentialHash, a.wallet.hash))).toHaveLength(0);
    await database.db.update(authChallenges).set({
      createdAt: new Date(Date.now() - 60_000), expiresAt: new Date(Date.now() - 30_000),
    }).where(eq(authChallenges.id, a.challenge.id));
    await expect(auth.verify(a.input, a.binding)).rejects.toMatchObject({ code: "CHALLENGE_INVALID" });
    expect(await database.db.select().from(wallets).where(eq(wallets.credentialHash, a.wallet.hash))).toHaveLength(0);
  });

  it("rejects expired, revoked and suspended sessions and rotates prior tokens on login", async () => {
    const a = await attempt();
    const first = await auth.verify(a.input, a.binding);
    const next = await attempt(a.wallet);
    const second = await auth.verify(next.input, next.binding, first.token);
    expect(second.token).not.toBe(first.token);
    expect(await auth.lookup(first.token)).toBeNull();
    const live = await auth.lookup(second.token);
    expect(live?.userId).toBeTruthy();

    await database.db.update(sessions).set({ createdAt: new Date(Date.now() - 60_000), expiresAt: new Date(Date.now() - 30_000) })
      .where(eq(sessions.tokenHash, digest(second.token)));
    expect(await auth.lookup(second.token)).toBeNull();

    const b = await attempt(a.wallet);
    const current = await auth.verify(b.input, b.binding);
    await auth.logout(current.token);
    expect(await auth.lookup(current.token)).toBeNull();

    const c = await attempt(a.wallet);
    const suspended = await auth.verify(c.input, c.binding);
    await database.db.update(users).set({ status: "suspended" }).where(eq(users.id, live!.userId));
    expect(await auth.lookup(suspended.token)).toBeNull();
    const retry = await attempt(a.wallet);
    await expect(auth.verify(retry.input, retry.binding)).rejects.toMatchObject({ code: "ACCOUNT_UNAVAILABLE" });
    const [row] = await database.db.select().from(authChallenges).where(eq(authChallenges.id, retry.challenge.id));
    expect(row.consumedAt).toBeNull();
  });

  it("enforces durable issuance quotas and database identity constraints", async () => {
    const wallet = walletFixture();
    const binding = opaqueToken();
    for (let i = 0; i < 10; i++) await auth.createChallenge(wallet.address, binding);
    await expect(auth.createChallenge(wallet.address, binding)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    const result = await database.db.execute(sql`
      select conname from pg_constraint where conname in ('wallets_identity_unique', 'sessions_wallet_owner_fk')
    `);
    expect(result.rows).toHaveLength(2);
  });

  it("awards an app-scoped username to one concurrent claimant and returns a safe public projection", async () => {
    const [first, second] = await Promise.all([account(), account()]);
    const service = socialService(database.db, testAuthConfig);
    const handle = "race_" + randomUUID().replaceAll("-", "").slice(0, 16);
    const outcomes = await Promise.allSettled([first, second].map(({ identity }, index) => service.register(
      identity.userId, registrationInput.parse({ ...initialProfile, handle: index ? handle.toUpperCase() : handle }),
    )));
    const winners = outcomes.filter((outcome) => outcome.status === "fulfilled");
    expect(winners).toHaveLength(1);
    expect(outcomes.find((outcome) => outcome.status === "rejected")?.reason).toMatchObject({ code: "HANDLE_TAKEN" });
    const found = await findPublicProfile(database.db, handle.toUpperCase());
    expect(found).toEqual(winners[0].value);
    expect(found).not.toHaveProperty("userId");
    expect([first.identity.userId, second.identity.userId]).not.toContain(found?.id);
  });

  it("binds the challenge to one login, verifies both proofs and revokes old keys on rotation", async () => {
    const owner = await profileAccount();
    const next = await candidate(owner);
    const otherLogin = await attempt(owner.wallet);
    const otherToken = await auth.verify(otherLogin.input, otherLogin.binding);
    const otherSession = (await auth.lookup(otherToken.token))!;
    await expect(owner.service.complete(otherSession, next.proof)).rejects.toMatchObject({ code: "CHALLENGE_INVALID" });
    await expect(owner.service.complete(owner.identity, { ...next.proof, possession: "00".repeat(64) }))
      .rejects.toMatchObject({ code: "PROOF_INVALID" });
    const attempts = await Promise.allSettled([
      owner.service.complete(owner.identity, next.proof), owner.service.complete(owner.identity, next.proof),
    ]);
    expect(attempts.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    await expect(owner.service.complete(owner.identity, next.proof)).rejects.toMatchObject({ code: "CHALLENGE_INVALID" });

    const [rotation, stale] = await Promise.all([
      candidate(owner, next.deviceId, next.claims.id), candidate(owner, next.deviceId, next.claims.id),
    ]);
    const otherOwner = await profileAccount();
    await expect(owner.service.revoke(otherOwner.identity.userId, next.claims.id)).rejects.toMatchObject({ code: "DEVICE_NOT_FOUND" });
    await owner.service.complete(owner.identity, rotation.proof);
    await expect(owner.service.complete(owner.identity, stale.proof)).rejects.toMatchObject({ code: "DEVICE_CHANGED" });
    expect(await owner.service.listDevices(owner.identity.userId)).toMatchObject([{ id: rotation.claims.id, lastSequence: "0" }]);
    expect(await owner.service.publicRevocation(next.claims.id)).toEqual({
      delegationId: next.claims.id, actor: owner.profile.id, environment: testAuthConfig.scope, revokedAt: expect.any(String),
    });
    await expect(owner.service.ingest(owner.identity.userId, next.key.event(profileUpdate(next.claims))))
      .rejects.toMatchObject({ code: "DEVICE_INACTIVE" });
    await auth.logout(owner.token);
    expect(await owner.service.listDevices(owner.identity.userId)).toHaveLength(1);
  });

  it("atomically applies only the next sequence and gives concurrent duplicates the same receipt", async () => {
    const owner = await profileAccount();
    const device = await candidate(owner);
    await owner.service.complete(owner.identity, device.proof);
    const submit = (seq: string, bio: string) => owner.service.ingest(
      owner.identity.userId, device.key.event(profileUpdate(device.claims, seq, { ...initialProfile, bio })),
    );
    await expect(submit("2", "Skipped sequence")).rejects.toMatchObject({ code: "SEQUENCE_CONFLICT" });
    const [first, retry] = await Promise.all([submit("1", "First update"), submit("1", "First update")]);
    expect(first.eventId).toBe(retry.eventId);
    expect(first.acceptedAt).toBe(retry.acceptedAt);
    expect([first.duplicate, retry.duplicate]).toContain(false);
    expect([first.duplicate, retry.duplicate]).toContain(true);
    await expect(submit("1", "Different payload")).rejects.toMatchObject({ code: "SEQUENCE_CONFLICT" });
    expect((await findPublicProfile(database.db, owner.profile.handle))?.bio).toBe("First update");
    expect(await database.db.select().from(socialEvents).where(eq(socialEvents.delegationId, device.claims.id))).toHaveLength(1);
    expect(await database.db.select().from(socialOutbox).where(eq(socialOutbox.eventId, first.eventId))).toHaveLength(1);

    const now = Date.now();
    const expired: DelegationClaims = {
      ...device.claims, notBefore: new Date(now - 60_000).toISOString(), expiresAt: new Date(now - 30_000).toISOString(),
    };
    const expiredProof = owner.wallet.proof(walletDelegationMessage(expired));
    await database.db.update(delegations).set({
      claims: expired, expiresAt: new Date(expired.expiresAt), walletSignature: expiredProof.signature,
      walletKey: expiredProof.key, possession: device.key.possession(expired),
    }).where(eq(delegations.id, expired.id));
    await expect(submit("2", "Expired")).rejects.toMatchObject({ code: "DEVICE_INACTIVE" });
    await owner.service.revoke(owner.identity.userId, expired.id);
    await expect(submit("1", "First update")).resolves.toMatchObject({ duplicate: true, eventId: first.eventId });
    expect((await owner.service.ownProfile(owner.identity.userId))?.bio).toBe("First update");
  });
});
