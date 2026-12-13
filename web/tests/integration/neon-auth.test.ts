import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { loadEnvFile } from "node:process";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "@/db";
import {
  anchorBatches, anchorBatchEvents, authChallenges, delegations, media, onchainProfiles, paymentIntents, paymentReceipts, paymentRequests, publications, publicationMedia, publicationVersions, sessions, socialEvents, socialOutbox, users, wallets,
} from "@/db/schema";
import { ANCHOR_METADATA_LABEL, buildAnchorChainMetadata } from "@/lib/anchors/contracts";
import { verifyMerkleProof } from "@/lib/anchors/merkle";
import type { AnchorChainTransaction, AnchorProvider } from "@/lib/anchors/provider";
import { anchorService, publicationAnchorMap } from "@/lib/anchors/service";
import { DEFAULT_V3_COST_MODEL_LIST } from "@meshsdk/common";
import { toPlutusData } from "@meshsdk/core-cst";
import { loadProfileBlueprint } from "@/lib/onchain-identity/blueprint";
import { buildCip68ProfileDatum } from "@/lib/onchain-identity/datum";
import type { OnchainProvider, ScriptChainTx, ScriptUtxo } from "@/lib/onchain-identity/provider";
import { onchainIdentityService } from "@/lib/onchain-identity/service";
import { digest, opaqueToken } from "@/lib/auth/challenge";
import { createAuthService } from "@/lib/auth/service";
import { eventEnvelope, registrationInput, socialScopes, walletDelegationMessage, type DelegationClaims, type SocialScope } from "@/lib/social-signing/contracts";
import { findPublicProfile, socialService } from "@/lib/social-signing/service";
import { maxThreadDepth, type PublicationAction } from "@/lib/publications/contracts";
import { decodeCursor } from "@/lib/publications/cursor";
import { findPublication, profilePublications, publicationReplies, publicFeed } from "@/lib/publications/queries";
import { expireAbandonedMedia } from "@/lib/media/service";
import { walletFixture, testAuthConfig } from "../fixtures/wallet";
import { initialProfile, profileUpdate, socialKeyFixture } from "../fixtures/social";
import { exerciseActivityCursor, exerciseGraph, graphAccount, graphBody } from "../fixtures/graph";
import { profileGraph } from "@/lib/social-graph/queries";
import { setBookmark, setPreference } from "@/lib/social-graph/preferences";
import { createRequest, issueDestination, readRequest, verifyDestination } from "@/lib/payments/destinations";
import { paymentService } from "@/lib/payments/service";
import { inspectPayment } from "@/lib/payments/ledger";
import type { ChainProvider, ChainTransaction } from "@/lib/payments/provider";
import { paymentFixture, protocol, slot } from "../fixtures/payment";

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

  async function paymentAccount(wallet = walletFixture()) {
    const a = await attempt(wallet);
    const { token } = await auth.verify(a.input, a.binding);
    const identity = (await auth.lookup(token))!;
    const service = socialService(database.db, testAuthConfig);
    const profile = await service.register(identity.userId, { ...initialProfile, handle: "payer_" + randomUUID().slice(0, 8) });
    return { wallet, profile, identity };
  }

  it("requires both a stake identity and receiving-key proof, consumes the challenge once and invalidates old requests", async () => {
    const { db } = database;
    const owner = await paymentAccount(walletFixture("stake"));
    const intruder = await paymentAccount();
    const receiving = walletFixture();
    const origin = testAuthConfig.origin;
    await expect(issueDestination(db, owner.identity, origin, { action: "set", address: walletFixture("payment", 1).address }))
      .rejects.toMatchObject({ code: "INVALID_PAYMENT_ADDRESS" });
    const challenge = await issueDestination(db, owner.identity, origin, { action: "set", address: receiving.address });
    const proofs = { id: challenge.id, identity: owner.wallet.proof(challenge.message), payment: receiving.proof(challenge.message) };
    await expect(verifyDestination(db, intruder.identity, origin, proofs)).rejects.toMatchObject({ code: "DESTINATION_PROOF_INVALID" });
    await expect(verifyDestination(db, owner.identity, origin, { id: challenge.id, identity: proofs.identity }))
      .rejects.toMatchObject({ code: "DESTINATION_PROOF_INVALID" });
    const result = await Promise.allSettled([verifyDestination(db, owner.identity, origin, proofs), verifyDestination(db, owner.identity, origin, proofs)]);
    expect(result.filter((entry) => entry.status === "fulfilled")).toHaveLength(1);
    const request = await createRequest(db, owner.identity, { asset: "lovelace", amount: "2000000", description: "Fixture", minutes: 5 });
    expect(await readRequest(db, request.token)).toMatchObject({ amount: "2000000", recipient: { address: receiving.address } });
    await db.update(paymentRequests).set({ expiresAt: new Date(0) }).where(eq(paymentRequests.token, request.token));
    await expect(readRequest(db, request.token)).rejects.toMatchObject({ code: "REQUEST_UNAVAILABLE" });
    const replacement = await createRequest(db, owner.identity, { asset: "lovelace", amount: "2000000", description: "Fixture", minutes: 5 });
    const disable = await issueDestination(db, owner.identity, origin, { action: "disable" });
    await expect(verifyDestination(db, owner.identity, origin, { id: disable.id, identity: owner.wallet.proof(disable.message) }))
      .resolves.toEqual({ destination: null });
    await expect(readRequest(db, replacement.token)).rejects.toMatchObject({ code: "REQUEST_UNAVAILABLE" });
  }, 90_000);

  it("binds one wallet submission, verifies and reconciles a private receipt, and counts confirmed ADA tips only", async () => {
    const { db } = database;
    const { sender, coin } = paymentFixture();
    const [payer, payee, bystander] = await Promise.all([paymentAccount(sender), paymentAccount(), paymentAccount()]);
    const origin = testAuthConfig.origin;
    const verification = await issueDestination(db, payee.identity, origin, { action: "set", address: payee.wallet.address });
    const { destination } = await verifyDestination(db, payee.identity, origin, { id: verification.id, identity: payee.wallet.proof(verification.message) });
    const accounts = socialService(db, testAuthConfig);
    const social = socialKeyFixture();
    const { claims } = await accounts.issue(payee.identity, { deviceId: randomUUID(), label: "Payment fixture", publicKey: social.publicKey, scopes: [...socialScopes], replaces: null });
    await accounts.complete(payee.identity, { challengeId: claims.id, ...payee.wallet.proof(walletDelegationMessage(claims)), possession: social.possession(claims) });
    const publicationId = randomUUID();
    await accounts.ingest(payee.identity.userId, social.event(eventEnvelope.parse({ version: 1, domain: "kalki.social.v1", environment: "preprod",
      actor: payee.profile.id, delegationId: claims.id, seq: "1", type: "publication.create", payload: { ...graphBody, publicationId },
      clientCreatedAt: new Date().toISOString(),
    })));
    let observed: ChainTransaction | null = null;
    const block = { hash: "80".repeat(32), height: 200, slot };
    let head = 201;
    const chain: ChainProvider = { coins: async () => [coin], params: protocol, tip: async () => ({ ...block, height: head }),
      transaction: async () => observed, canonicalBlock: async () => block };
    const service = paymentService(db, chain, 3);
    const data = { type: "publication_tip" as const, id: randomUUID(), sender: payer.wallet.address, publicationId,
      destinationId: destination!.destinationId, asset: "lovelace", amount: "2000000" };
    const { message } = await service.create(payer.identity, origin, data);
    await expect(service.create(payer.identity, origin, data)).resolves.toMatchObject({ intent: { id: data.id } });
    await expect(service.read(bystander.identity.userId, data.id)).rejects.toMatchObject({ code: "PAYMENT_NOT_FOUND" });
    const inputs = [{ txHash: coin.txHash, index: coin.index }];
    await expect(service.bind(payer.identity.userId, data.id, { proof: payee.wallet.proof(message), inputs }))
      .rejects.toMatchObject({ code: "FUNDING_PROOF_INVALID" });
    const { intent, unsigned } = await service.bind(payer.identity.userId, data.id, { proof: payer.wallet.proof(message), inputs });
    const hash = intent.hash!;
    const witness = payer.wallet.witness(hash);
    const reservations = await Promise.allSettled([service.reserveSubmission(payer.identity.userId, data.id, witness),
      service.reserveSubmission(payer.identity.userId, data.id, witness)]);
    expect(reservations.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    await expect(service.submittedHash(payer.identity.userId, data.id, "ff".repeat(32))).rejects.toMatchObject({ code: "HASH_MISMATCH" });
    await service.submittedHash(payer.identity.userId, data.id, hash);
    await expect(service.reconcile(payer.identity.userId, data.id)).resolves.toMatchObject({ intent: { status: "submitted" } });
    expect((await findPublication(db, publicationId))?.confirmedAdaTips).toBe("0");
    const parsed = inspectPayment(unsigned!, { sender: payer.wallet.address, recipient: payee.wallet.address,
      asset: data.asset, amount: data.amount, outputLovelace: intent.outputLovelace! });
    observed = { hash, valid: true, blockHeight: block.height, blockHash: block.hash, slot, fee: intent.fee!,
      inputs: [coin], outputs: parsed.outputs.map((output, index) => ({ ...output, index, txHash: hash })) };
    await expect(service.reconcile(payer.identity.userId, data.id)).resolves.toMatchObject({ intent: { status: "included", confirmations: 2 } });
    head = 202;
    await Promise.all([service.reconcile(payer.identity.userId, data.id), service.reconcile(payer.identity.userId, data.id)]);
    const [receipt] = await db.select().from(paymentReceipts).where(eq(paymentReceipts.intentId, data.id));
    expect(receipt).toMatchObject({ txHash: hash, outputIndex: parsed.outputIndex, amount: data.amount });
    const { intent: duplicate } = await service.create(payer.identity, origin, { ...data, id: randomUUID() });
    await expect(db.insert(paymentReceipts).values({ ...receipt, intentId: duplicate.id }).onConflictDoNothing().returning()).resolves.toEqual([]);
    expect((await findPublication(db, publicationId))?.confirmedAdaTips).toBe("2000000");
    expect((await service.history(bystander.identity)).items).toEqual([]);
    expect((await service.history(payee.identity)).items[0]).toMatchObject({ id: data.id, status: "confirmed", outgoing: false });
    observed = null;
    await service.reconcile(payer.identity.userId, data.id);
    expect((await findPublication(db, publicationId))?.confirmedAdaTips).toBe("0");
    expect((await db.select().from(paymentIntents).where(eq(paymentIntents.id, data.id)))[0].status).toBe("reconciliation_required");
  }, 120_000);

  it("persists engagement, quote history, private preferences and chronological following activity", async () => {
    await exerciseGraph(database.db);
  }, 180_000);

  it("paginates following activity through same-time publication and repost IDs without duplicates", async () => {
    await exerciseActivityCursor(database.db);
  }, 90_000);

  it("serializes concurrent edge mutations across devices and a block across accounts", async () => {
    const [reader, author] = await Promise.all([graphAccount(database.db), graphAccount(database.db)]);
    const [first, second, writer] = await Promise.all([reader.authorize(), reader.authorize(), author.authorize()]);
    const publicationId = randomUUID();
    const payload = { publicationId };
    await writer.send("publication.create", { ...graphBody, publicationId });
    for (const [type, target] of [
      ["reaction.like", payload], ["follow.create", { targetProfileId: author.profile.id }], ["repost.create", payload],
    ] as const) {
      const results = await Promise.all([first.send(type, target), second.send(type, target)]);
      expect(results.map(({ changed }) => changed).sort()).toEqual([false, true]);
    }
    expect((await findPublication(database.db, publicationId))?.engagement).toMatchObject({ likes: 1, reposts: 1 });
    expect(await profileGraph(database.db, author.profile.id, null)).toMatchObject({ followers: 1 });
    const quote = { ...graphBody, publicationId: randomUUID(), quotedPublicationId: publicationId };
    const [result, block] = await Promise.allSettled([
      first.send("publication.quote", quote), setPreference(database.db, author.profile.id, "blocks", reader.profile.id, true),
    ]);
    expect(block.status).toBe("fulfilled");
    if (result.status === "rejected") expect(result.reason).toMatchObject({ code: "INTERACTION_UNAVAILABLE" });
    await expect(first.send("publication.quote", { ...quote, publicationId: randomUUID() }))
      .rejects.toMatchObject({ code: "INTERACTION_UNAVAILABLE" });
    await second.send("reaction.unlike", payload);
    await second.send("repost.delete", payload);
    await second.send("follow.delete", { targetProfileId: author.profile.id });
    expect((await findPublication(database.db, publicationId))?.engagement).toMatchObject({ likes: 0, reposts: 0 });
    expect(await profileGraph(database.db, author.profile.id, null)).toMatchObject({ followers: 0 });
  }, 90_000);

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

  async function candidate(owner: Awaited<ReturnType<typeof profileAccount>>, deviceId = randomUUID(),
    replaces: string | null = null, scopes?: SocialScope[]) {
    const key = socialKeyFixture();
    const { claims } = await owner.service.issue(owner.identity, { deviceId, label: "Fixture browser", publicKey: key.publicKey, replaces, scopes });
    const proof = {
      challengeId: claims.id,
      ...owner.wallet.proof(walletDelegationMessage(claims)),
      possession: key.possession(claims),
    };
    return { claims, key, proof, deviceId };
  }

  async function publishingDevice(owner: Awaited<ReturnType<typeof profileAccount>>) {
    const device = await candidate(owner, randomUUID(), null, [...socialScopes]);
    await owner.service.complete(owner.identity, device.proof);
    return device;
  }

  const postBody = { content: "Integration publication", contentWarning: null, attachments: [] };
  function publicationEvent(device: Awaited<ReturnType<typeof candidate>>, seq: number, type: PublicationAction, payload: object) {
    const { claims, key } = device;
    return key.event(eventEnvelope.parse({
      version: 1, domain: "kalki.social.v1", environment: claims.environment, actor: claims.actor,
      delegationId: claims.id, seq: String(seq), type, payload, clientCreatedAt: "2026-12-12T00:00:00.000Z",
    }));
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

  it("requires upgraded grants, atomically deduplicates publications, and rolls back invalid projections", async () => {
    const owner = await profileAccount();
    const old = await candidate(owner);
    await owner.service.complete(owner.identity, old.proof);
    const publicationId = randomUUID();
    const body = { ...postBody, publicationId };
    const user = owner.identity.userId;
    await expect(owner.service.ingest(user, publicationEvent(old, 1, "publication.create", body)))
      .rejects.toMatchObject({ code: "EVENT_UNAUTHORIZED" });
    const next = await candidate(owner, old.deviceId, old.claims.id, [...socialScopes]);
    await owner.service.complete(owner.identity, next.proof);
    const bad = publicationEvent(next, 1, "reply.create", { ...body, parentPublicationId: publicationId });
    await expect(owner.service.ingest(user, bad)).rejects.toMatchObject({ code: "INVALID_THREAD" });
    await expect(owner.service.ingest(user, publicationEvent(next, 1, "reply.create", { ...body, parentPublicationId: randomUUID() })))
      .rejects.toMatchObject({ code: "PARENT_UNAVAILABLE" });
    expect(await findPublication(database.db, publicationId)).toBeNull();
    expect(await database.db.select().from(socialEvents).where(eq(socialEvents.delegationId, next.claims.id))).toHaveLength(0);
    const valid = publicationEvent(next, 1, "publication.create", body);
    const [first, retry] = await Promise.all([owner.service.ingest(user, valid), owner.service.ingest(user, valid)]);
    expect(first.eventId).toBe(retry.eventId);
    expect([first.duplicate, retry.duplicate].filter(Boolean)).toHaveLength(1);
    expect(await database.db.select().from(publicationVersions).where(eq(publicationVersions.publicationId, publicationId))).toHaveLength(1);
    expect(await database.db.select().from(socialOutbox).where(eq(socialOutbox.eventId, first.eventId))).toHaveLength(1);
    await expect(owner.service.ingest(user, publicationEvent(next, 2, "publication.create", body)))
      .rejects.toMatchObject({ code: "PUBLICATION_EXISTS" });
  });

  it("rejects other owners and stale edits, retaining each signed version and a neutral tombstone", async () => {
    const [owner, other] = await Promise.all([profileAccount(), profileAccount()]);
    const [first, second, stranger] = await Promise.all([publishingDevice(owner), publishingDevice(owner), publishingDevice(other)]);
    const publicationId = randomUUID();
    const user = owner.identity.userId;
    await owner.service.ingest(user, publicationEvent(first, 1, "publication.create", { ...postBody, publicationId }));
    const update = { ...postBody, publicationId, expectedVersion: 1, content: "Edited" };
    await expect(other.service.ingest(other.identity.userId, publicationEvent(stranger, 1, "publication.edit", update)))
      .rejects.toMatchObject({ code: "PUBLICATION_NOT_FOUND" });
    const race = await Promise.allSettled([
      owner.service.ingest(user, publicationEvent(first, 2, "publication.edit", update)),
      owner.service.ingest(user, publicationEvent(second, 1, "publication.edit", { ...update, content: "Concurrent edit" })),
    ]);
    expect(race.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(race.find((result) => result.status === "rejected")?.reason).toMatchObject({ code: "VERSION_CONFLICT" });
    const replyId = randomUUID();
    await other.service.ingest(other.identity.userId, publicationEvent(stranger, 1, "reply.create", {
      ...postBody, publicationId: replyId, parentPublicationId: publicationId,
    }));
    const inUse = race[0].status === "fulfilled" ? first : second;
    const sequence = inUse === first ? 3 : 2;
    const removePayload = { publicationId, expectedVersion: 2 };
    await expect(other.service.ingest(other.identity.userId, publicationEvent(stranger, 2, "publication.delete", removePayload)))
      .rejects.toMatchObject({ code: "PUBLICATION_NOT_FOUND" });
    await owner.service.ingest(user, publicationEvent(inUse, sequence, "publication.delete", removePayload));
    await expect(owner.service.ingest(user, publicationEvent(inUse, sequence + 1, "publication.edit", update)))
      .rejects.toMatchObject({ code: "PUBLICATION_DELETED" });
    await expect(owner.service.ingest(user, publicationEvent(inUse, sequence + 1, "publication.delete", removePayload)))
      .rejects.toMatchObject({ code: "PUBLICATION_DELETED" });
    expect(await findPublication(database.db, publicationId)).toMatchObject({ deleted: true, text: null, media: [], replies: 1 });
    expect((await publicationReplies(database.db, publicationId, null))?.items[0]).toMatchObject({ id: replyId, rootId: publicationId });
    expect((await profilePublications(database.db, owner.profile.id, "posts", null)).items).toEqual([]);
    expect(await database.db.select().from(publicationVersions).where(eq(publicationVersions.publicationId, publicationId))).toHaveLength(3);
    await expect(other.service.ingest(other.identity.userId, publicationEvent(stranger, 2, "reply.create", {
      ...postBody, publicationId: randomUUID(), parentPublicationId: publicationId,
    }))).rejects.toMatchObject({ code: "PARENT_UNAVAILABLE" });
  }, 60_000);

  it("derives roots, bounds nesting, excludes restricted parents and paginates deterministically", async () => {
    const owner = await profileAccount();
    const device = await publishingDevice(owner);
    const user = owner.identity.userId;
    const rootId = randomUUID();
    await owner.service.ingest(user, publicationEvent(device, 1, "publication.create", { ...postBody, publicationId: rootId }));
    let parentId = rootId;
    for (let depth = 1; depth <= maxThreadDepth; depth++) {
      const id = randomUUID();
      await owner.service.ingest(user, publicationEvent(device, depth + 1, "reply.create", { ...postBody, publicationId: id, parentPublicationId: parentId }));
      parentId = id;
    }
    expect(await findPublication(database.db, parentId)).toMatchObject({ rootId, depth: maxThreadDepth });
    const nextSeq = maxThreadDepth + 2;
    await expect(owner.service.ingest(user, publicationEvent(device, nextSeq, "reply.create", {
      ...postBody, publicationId: randomUUID(), parentPublicationId: parentId,
    }))).rejects.toMatchObject({ code: "THREAD_DEPTH" });
    await database.db.update(publications).set({ visibility: "restricted" }).where(eq(publications.id, rootId));
    expect(await findPublication(database.db, rootId)).toBeNull();
    await expect(owner.service.ingest(user, publicationEvent(device, nextSeq, "reply.create", {
      ...postBody, publicationId: randomUUID(), parentPublicationId: rootId,
    }))).rejects.toMatchObject({ code: "PARENT_UNAVAILABLE" });
    await database.db.update(publications).set({ visibility: "public" }).where(eq(publications.id, rootId));
    const inserted = [];
    for (let n = 0; n < 21; n++) {
      const publicationId = randomUUID();
      inserted.push(publicationId);
      await owner.service.ingest(user, publicationEvent(device, nextSeq + n, "reply.create", { ...postBody, publicationId, parentPublicationId: rootId }));
    }
    const first = (await publicationReplies(database.db, rootId, null))!;
    expect(first.items).toHaveLength(20);
    const more = await publicationReplies(database.db, rootId, decodeCursor(first.nextCursor));
    const ids = [...first.items, ...more!.items].map(({ id }) => id);
    expect(new Set(ids).size).toBe(22);
    expect(ids).toEqual(expect.arrayContaining(inserted));
  }, 120_000);

  it("binds images to their owner and historical version and expires abandoned uploads without dropping references", async () => {
    const [owner, other] = await Promise.all([profileAccount(), profileAccount()]);
    const device = await publishingDevice(owner);
    const user = owner.identity.userId;
    const cid = "bafkreicvhjv5mipe2mk4uiq77tg5ykl7qevnj43ubonhtfj5jcseflxvsm";
    const values = {
      cid, provider: "pinata", providerFileId: "fixture-" + randomUUID(), contentType: "image/webp", sizeBytes: 112,
      width: 2, height: 2, contentSha256: "a".repeat(64), status: "ready" as const,
      verifiedAt: new Date(), expiresAt: new Date(Date.now() + 300_000),
    };
    const [otherImage, own, abandoned] = await database.db.insert(media).values([
      { ...values, ownerUserId: other.identity.userId },
      { ...values, ownerUserId: user },
      { ...values, ownerUserId: user, expiresAt: new Date(Date.now() - 1_000) },
    ]).returning();
    const publicationId = randomUUID();
    const payload = (mediaId: string) => ({
      content: "", attachments: [{ mediaId, cid, position: 0, altText: "Fixture image" }], contentWarning: "Image warning", publicationId,
    });
    for (const denied of [otherImage, abandoned]) {
      await expect(owner.service.ingest(user, publicationEvent(device, 1, "publication.create", payload(denied.id))))
        .rejects.toMatchObject({ code: "MEDIA_UNAVAILABLE" });
    }
    await owner.service.ingest(user, publicationEvent(device, 1, "publication.create", payload(own.id)));
    expect(await findPublication(database.db, publicationId)).toMatchObject({
      contentWarning: "Image warning", media: [{ mediaId: own.id, width: 2, height: 2 }],
    });
    expect((await profilePublications(database.db, owner.profile.id, "media", null)).items[0].id).toBe(publicationId);
    await owner.service.ingest(user, publicationEvent(device, 2, "publication.edit", { ...postBody, publicationId, expectedVersion: 1 }));
    await database.db.update(media).set({ expiresAt: new Date(Date.now() - 1_000) }).where(eq(media.id, own.id));
    await expireAbandonedMedia(database.db, user);
    await expireAbandonedMedia(database.db, user);
    expect((await database.db.select().from(media).where(eq(media.id, abandoned.id)))[0].status).toBe("expired");
    expect((await database.db.select().from(media).where(eq(media.id, own.id)))[0].status).toBe("ready");
    expect(await database.db.select().from(publicationMedia).where(eq(publicationMedia.publicationId, publicationId))).toHaveLength(1);
  }, 60_000);

  it("serializes revocation with ingestion and rejects new backdated events", async () => {
    const owner = await profileAccount();
    const device = await publishingDevice(owner);
    const user = owner.identity.userId;
    const id = randomUUID();
    const signed = publicationEvent(device, 1, "publication.create", { ...postBody, publicationId: id });
    const [accept, revoke] = await Promise.allSettled([owner.service.ingest(user, signed), owner.service.revoke(user, device.claims.id)]);
    expect(revoke.status).toBe("fulfilled");
    if (accept.status === "fulfilled") {
      expect(await findPublication(database.db, id)).toMatchObject({ id });
      await expect(owner.service.ingest(user, signed)).resolves.toMatchObject({ duplicate: true });
    } else {
      expect(accept.reason).toMatchObject({ code: "DEVICE_INACTIVE" });
      expect(await findPublication(database.db, id)).toBeNull();
    }
    const sequence = accept.status === "fulfilled" ? 2 : 1;
    await expect(owner.service.ingest(user, publicationEvent(device, sequence, "publication.create", {
      ...postBody, publicationId: randomUUID(),
    }))).rejects.toMatchObject({ code: "DEVICE_INACTIVE" });
    const feed = await publicFeed(database.db, null);
    expect(feed.items.length).toBeLessThanOrEqual(20);
  });

  it("enforces one canonical CIP-68 profile, reconciles ambiguous submissions, updates metadata, and drops badge on transfer", async () => {
    const { db } = database;
    const blueprint = loadProfileBlueprint();
    expect(blueprint).not.toBeNull();
    const owner = await paymentAccount();
    const intruder = await paymentAccount();
    const buyer = walletFixture();
    const origin = testAuthConfig.origin;
    const seedUtxo: ScriptUtxo = {
      txHash: "11".repeat(32), index: 0, address: owner.wallet.address, value: { lovelace: 20_000_000n },
      inlineDatum: null, dataHash: null, referenceScriptHash: null, collateral: false, reference: false,
    };
    const collUtxo: ScriptUtxo = {
      txHash: "22".repeat(32), index: 0, address: owner.wallet.address, value: { lovelace: 5_000_000n },
      inlineDatum: null, dataHash: null, referenceScriptHash: null, collateral: false, reference: false,
    };
    const feeUtxo: ScriptUtxo = {
      txHash: "33".repeat(32), index: 0, address: owner.wallet.address, value: { lovelace: 10_000_000n },
      inlineDatum: null, dataHash: null, referenceScriptHash: null, collateral: false, reference: false,
    };
    const protocolBundle = {
      params: {
        epoch: 240, minFeeA: 44, minFeeB: 155381, maxTxSize: 16384, maxValSize: 5000, coinsPerUtxoSize: 4310,
        maxBlockSize: 90112, maxBlockHeaderSize: 1100, keyDeposit: 2000000, poolDeposit: 500000000, decentralisation: 0,
        minPoolCost: "170000000", priceMem: 0.0577, priceStep: 0.0000721, maxTxExMem: "14000000", maxTxExSteps: "10000000000",
        maxBlockExMem: "62000000", maxBlockExSteps: "20000000000", collateralPercent: 150, maxCollateralInputs: 3, minFeeRefScriptCostPerByte: 15,
      },
      costModels: [[], [], DEFAULT_V3_COST_MODEL_LIST],
    };
    const headHeight = 300;
    const blockHash = "77".repeat(32);
    const txs = new Map<string, ScriptChainTx>();
    let liveRefUtxo: ScriptUtxo | null = null;
    let userHolderAddress = owner.wallet.address;
    let walletUtxos: ScriptUtxo[] = [seedUtxo, collUtxo, feeUtxo];
    const chain: OnchainProvider = {
      tip: async () => ({ hash: "88".repeat(32), height: headHeight, slot }),
      canonicalBlock: async (height) => ({ hash: blockHash, height, slot: slot - 5 }),
      scriptParams: async () => protocolBundle,
      addressUtxos: async (address) => address === owner.wallet.address ? walletUtxos : [],
      assetUtxos: async () => liveRefUtxo ? [liveRefUtxo] : [],
      assetHolders: async (unit) => {
        if (liveRefUtxo && liveRefUtxo.value[unit] === 1n) return [{ address: blueprint!.metadataScriptAddress, quantity: 1n }];
        return [{ address: userHolderAddress, quantity: 1n }];
      },
      transaction: async (hash) => txs.get(hash) ?? null,
    };
    const svc = onchainIdentityService(db, { origin, confirmationDepth: 3, chain, blueprint });

    const { challenge } = await svc.issueChallenge(owner.identity, { action: "mint", ownerAddress: owner.wallet.address });
    await expect(svc.prepareMint(intruder.identity, {
      challengeId: challenge.id, identity: intruder.wallet.proof(challenge.message),
      seed: { txHash: seedUtxo.txHash, index: 0 }, inputs: [{ txHash: seedUtxo.txHash, index: 0 }],
      collateral: { txHash: collUtxo.txHash, index: 0 },
    })).rejects.toMatchObject({ code: "OWNER_PROOF_INVALID" });

    const req = {
      challengeId: challenge.id, identity: owner.wallet.proof(challenge.message),
      seed: { txHash: seedUtxo.txHash, index: 0 }, inputs: [{ txHash: seedUtxo.txHash, index: 0 }],
      collateral: { txHash: collUtxo.txHash, index: 0 },
    };
    const [r1, r2] = await Promise.allSettled([svc.prepareMint(owner.identity, req), svc.prepareMint(owner.identity, req)]);
    expect([r1, r2].filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const prepared = (r1.status === "fulfilled" ? r1.value : (r2 as PromiseFulfilledResult<Awaited<ReturnType<typeof svc.prepareMint>>>).value).registration;

    await expect(svc.issueChallenge(owner.identity, { action: "mint", ownerAddress: owner.wallet.address }))
      .rejects.toMatchObject({ code: "ONCHAIN_PROFILE_EXISTS" });

    const witness = owner.wallet.witness(prepared.mintTransactionHash);
    await expect(svc.reserveMint(owner.identity.userId, intruder.wallet.witness(prepared.mintTransactionHash)))
      .rejects.toMatchObject({ code: "INVALID_WITNESS" });
    await svc.reserveMint(owner.identity.userId, witness);
    await expect(svc.cancelMint(owner.identity.userId)).rejects.toMatchObject({ code: "MINT_STATE" });
    await svc.markMintSubmitted(owner.identity.userId, prepared.mintTransactionHash);

    const datum1 = toPlutusData(buildCip68ProfileDatum({
      policyId: prepared.policyId, ownerPaymentCredential: owner.wallet.hash, metadata: prepared.onchainMetadata,
    })).toCbor();
    liveRefUtxo = {
      txHash: prepared.mintTransactionHash, index: 0, address: blueprint!.metadataScriptAddress,
      value: { lovelace: BigInt(prepared.lockedLovelace), [prepared.referenceAssetUnit]: 1n },
      inlineDatum: datum1, dataHash: null, referenceScriptHash: null, collateral: false, reference: false,
    };
    const userNftUtxo: ScriptUtxo = {
      txHash: prepared.mintTransactionHash, index: 1, address: owner.wallet.address,
      value: { lovelace: BigInt(prepared.userOutputLovelace), [prepared.userAssetUnit]: 1n },
      inlineDatum: null, dataHash: null, referenceScriptHash: null, collateral: false, reference: false,
    };
    walletUtxos = [userNftUtxo, collUtxo, feeUtxo];
    txs.set(prepared.mintTransactionHash, {
      hash: prepared.mintTransactionHash, validContract: true, blockHash, blockHeight: 298, slot: slot - 5,
      fee: prepared.mintFee, inputs: [seedUtxo], outputs: [liveRefUtxo, userNftUtxo],
    });
    const confirmed = await svc.reconcileOwn(owner.identity.userId);
    expect(confirmed.registration).toMatchObject({ status: "confirmed", ownershipState: "verified", badgeVerified: true });

    // Transfer 222 user NFT -> verified badge removed immediately!
    userHolderAddress = buyer.address;
    const afterTransfer = await svc.publicIdentity(owner.profile.handle, { forceFresh: true });
    expect(afterTransfer).toMatchObject({ status: "ownership_unverified", ownershipState: "transferred", badgeVerified: false });

    // Provider unavailable -> stale/unverified instead of claiming verified ownership
    userHolderAddress = owner.wallet.address;
    await svc.reconcileOwn(owner.identity.userId);
    await db.update(onchainProfiles).set({ ownershipCheckedAt: new Date(0) }).where(eq(onchainProfiles.id, prepared.id));
    const offlineSvc = onchainIdentityService(db, { origin, confirmationDepth: 3, chain: null, blueprint });
    const staleView = await offlineSvc.publicIdentity(owner.profile.handle, { forceFresh: false });
    expect(staleView).toMatchObject({ stale: true, badgeVerified: false, status: "ownership_unverified" });
  }, 90_000);

  it("batches eligible public events only, enforces operator auth, confirms metadata anchors, and handles edits/deletions/rollbacks", async () => {
    const { db } = database;
    const operator = await paymentAccount();
    const author = await paymentAccount();
    const origin = testAuthConfig.origin;
    const accounts = socialService(db, testAuthConfig);
    const social = socialKeyFixture();
    const { claims } = await accounts.issue(author.identity, {
      deviceId: randomUUID(), label: "Anchor fixture", publicKey: social.publicKey, scopes: [...socialScopes], replaces: null,
    });
    await accounts.complete(author.identity, {
      challengeId: claims.id, ...author.wallet.proof(walletDelegationMessage(claims)), possession: social.possession(claims),
    });

    // 1. Create a public publication, a self-like, and a redundant unlike (projection_changed = false), plus a private bookmark & block
    const pubId = randomUUID();
    const r1 = await accounts.ingest(author.identity.userId, social.event(eventEnvelope.parse({
      version: 1, domain: "kalki.social.v1", environment: "preprod", actor: author.profile.id,
      delegationId: claims.id, seq: "1", type: "publication.create",
      payload: { ...graphBody, publicationId: pubId }, clientCreatedAt: new Date().toISOString(),
    })));
    const r2 = await accounts.ingest(author.identity.userId, social.event(eventEnvelope.parse({
      version: 1, domain: "kalki.social.v1", environment: "preprod", actor: author.profile.id,
      delegationId: claims.id, seq: "2", type: "reaction.like",
      payload: { publicationId: pubId }, clientCreatedAt: new Date().toISOString(),
    })));
    // Redundant unlike -> projectionChanged = false (excluded from outbox and batches)
    const r3 = await accounts.ingest(author.identity.userId, social.event(eventEnvelope.parse({
      version: 1, domain: "kalki.social.v1", environment: "preprod", actor: author.profile.id,
      delegationId: claims.id, seq: "3", type: "reaction.unlike",
      payload: { publicationId: pubId }, clientCreatedAt: new Date().toISOString(),
    })));
    expect(r3.changed).toBe(false);
    // Private bookmark & block -> never enter social_events or batches
    await setBookmark(db, author.identity.userId, pubId, true);
    await setPreference(db, author.profile.id, "blocks", operator.profile.id, true);

    const operatorCoin = { txHash: "11".repeat(32), index: 0, address: operator.wallet.address, value: { lovelace: 10_000_000n } };
    let observed: AnchorChainTransaction | null = null;
    const block = { hash: "77".repeat(32), height: 400, slot };
    let tipHeight = 402;
    const chain: AnchorProvider = {
      tip: async () => ({ ...block, height: tipHeight }),
      canonicalBlock: async (height) => ({ ...block, height }),
      params: protocol,
      coins: async () => [operatorCoin],
      transactionWithMetadata: async () => observed,
    };
    const svc = anchorService(db, {
      origin,
      confirmationDepth: 3,
      maxBatchSize: 100,
      operatorCredentials: new Set([operator.wallet.hash]),
      chain,
    });

    // Non-operator is rejected
    await expect(svc.prepareBatch(author.identity, { signerAddress: author.wallet.address }))
      .rejects.toMatchObject({ code: "OPERATOR_UNAUTHORIZED" });

    // Prepare batch -> contains only r1 & r2 (not r3, bookmarks, or blocks)
    const { batch, message } = await svc.prepareBatch(operator.identity, { signerAddress: operator.wallet.address });
    expect(batch.eventCount).toBe(2);
    const { manifest } = await svc.getBatchManifest(batch.id);
    expect(manifest.leaves.map((l) => l.eventId)).toEqual([r1.eventId, r2.eventId]);

    // In-flight batch prevents concurrent duplicate batching
    await expect(svc.prepareBatch(operator.identity, { signerAddress: operator.wallet.address }))
      .rejects.toMatchObject({ code: "ANCHOR_IN_FLIGHT" });

    // Bind, reserve (cannot duplicate-reserve), submit, and confirm on Preprod
    const { batch: bound } = await svc.bindBatch(operator.identity, batch.id, {
      proof: operator.wallet.proof(message),
      inputs: [{ txHash: operatorCoin.txHash, index: 0 }],
    });
    const witness = operator.wallet.witness(bound.anchorTransactionHash!);
    const reservations = await Promise.allSettled([
      svc.reserveBatch(operator.identity, batch.id, witness),
      svc.reserveBatch(operator.identity, batch.id, witness),
    ]);
    expect(reservations.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(svc.markBatchSubmitted(operator.identity, batch.id, "ff".repeat(32)))
      .rejects.toMatchObject({ code: "HASH_MISMATCH" });
    await svc.markBatchSubmitted(operator.identity, batch.id, bound.anchorTransactionHash!);

    observed = {
      hash: bound.anchorTransactionHash!,
      valid: true,
      blockHash: block.hash,
      blockHeight: block.height,
      slot: block.slot,
      fee: bound.fee!,
      inputs: [operatorCoin],
      outputs: [{ txHash: bound.anchorTransactionHash!, index: 0, address: operator.wallet.address, value: { lovelace: 9_000_000n } }],
      metadataEntries: [{
        label: ANCHOR_METADATA_LABEL,
        data: buildAnchorChainMetadata({
          batchId: batch.id, eventCount: 2, merkleRoot: batch.merkleRoot,
          manifestDigest: batch.manifestDigest, previousBatchRoot: null,
        }),
      }],
    };
    await Promise.all([
      svc.reconcileBatch(operator.identity, batch.id, true),
      svc.reconcileBatch(operator.identity, batch.id, true),
    ]);
    const verifiedV1 = await svc.verifyPublicationCurrentVersion(pubId, { refreshOnchain: true });
    expect(verifiedV1.overallStatus).toBe("anchored");
    expect(verifyMerkleProof(verifiedV1.proof, { expectedRoot: batch.merkleRoot, canonicalEvent: verifiedV1.publicEvent?.canonical }).valid).toBe(true);

    // Edit publication -> new v2 is NOT marked anchored while v1 stays in its confirmed batch
    await accounts.ingest(author.identity.userId, social.event(eventEnvelope.parse({
      version: 1, domain: "kalki.social.v1", environment: "preprod", actor: author.profile.id,
      delegationId: claims.id, seq: "4", type: "publication.edit",
      payload: { ...graphBody, content: "Edited v2", publicationId: pubId, expectedVersion: 1 },
      clientCreatedAt: new Date().toISOString(),
    })));
    const mapAfterEdit = await publicationAnchorMap(db, [pubId]);
    expect(mapAfterEdit.get(pubId)?.status).toBe("awaiting_anchor");
    const verifiedV2 = await svc.verifyPublicationCurrentVersion(pubId, { refreshOnchain: true });
    expect(verifiedV2.overallStatus).toBe("awaiting_anchor");

    // Delete publication -> commitment-only proof without republishing deleted text
    await accounts.ingest(author.identity.userId, social.event(eventEnvelope.parse({
      version: 1, domain: "kalki.social.v1", environment: "preprod", actor: author.profile.id,
      delegationId: claims.id, seq: "5", type: "publication.delete",
      payload: { publicationId: pubId, expectedVersion: 2 }, clientCreatedAt: new Date().toISOString(),
    })));
    const deletedProof = await svc.verifyEventById(r1.eventId, { refreshOnchain: true });
    expect(deletedProof.commitmentOnly).toBe(true);
    expect(deletedProof.publicEvent).toBeUndefined();
    expect(deletedProof.checks.merkleInclusionValid).toBe(true);

    // Rollback on-chain -> reconciliation_required
    observed = null;
    tipHeight = 403;
    const rolledBack = await svc.reconcileBatch(operator.identity, batch.id, true);
    expect(rolledBack.batch.status).toBe("reconciliation_required");
    await db.update(anchorBatchEvents).set({ active: false }).where(eq(anchorBatchEvents.batchId, batch.id));
    await db.update(anchorBatches).set({ status: "failed" }).where(eq(anchorBatches.id, batch.id));
  }, 90_000);
});
