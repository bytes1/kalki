import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { eq } from "drizzle-orm";
import { publications, publicationVersions, reposts, socialEvents, socialOutbox } from "@/db/schema";
import { opaqueToken } from "@/lib/auth/challenge";
import { createAuthService } from "@/lib/auth/service";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { eventEnvelope, publishingScopes, socialScopes, walletDelegationMessage, type SocialEvent, type SocialScope } from "@/lib/social-signing/contracts";
import { socialService } from "@/lib/social-signing/service";
import { decodeSignedEvent } from "@/lib/social-signing/verify";
import { findPublication, publicFeed } from "@/lib/publications/queries";
import { listConnections, profileGraph } from "@/lib/social-graph/queries";
import { activityPage, decodeActivityCursor, listBookmarks } from "@/lib/social-graph/timeline";
import { preferences, setBookmark, setPreference } from "@/lib/social-graph/preferences";
import { initialProfile, socialKeyFixture } from "./social";
import { testAuthConfig, walletFixture } from "./wallet";

export const graphBody = { content: "Signed graph fixture", attachments: [], contentWarning: null };

export async function graphAccount(db: AuthDatabase) {
  const auth = createAuthService(db, testAuthConfig);
  const service = socialService(db, testAuthConfig);
  const wallet = walletFixture();
  const binding = opaqueToken();
  const challenge = await auth.createChallenge(wallet.address, binding);
  const result = await auth.verify({ challengeId: challenge.id, ...wallet.proof(challenge.message) }, binding);
  const identity = (await auth.lookup(result.token))!;
  const profile = await service.register(identity.userId, { ...initialProfile, handle: "graph_" + randomUUID().slice(0, 8) });
  const viewer = { userId: identity.userId, profileId: profile.id };
  async function authorize(scopes: SocialScope[] = [...socialScopes], deviceId = randomUUID(), replaces: string | null = null) {
    const key = socialKeyFixture();
    const { claims } = await service.issue(identity, { label: "Graph test", deviceId, publicKey: key.publicKey, scopes, replaces });
    await service.complete(identity, {
      challengeId: claims.id, ...wallet.proof(walletDelegationMessage(claims)), possession: key.possession(claims),
    });
    let seq = 1;
    const sign = (type: SocialEvent["type"], payload: object, sequence = seq) => key.event(eventEnvelope.parse({
      version: 1, domain: "kalki.social.v1", environment: "preprod", actor: profile.id, delegationId: claims.id,
      seq: String(sequence), type, payload, clientCreatedAt: "2026-12-12T00:00:00.000Z",
    }));
    async function send(type: SocialEvent["type"], payload: object) {
      const receipt = await service.ingest(identity.userId, sign(type, payload));
      seq++;
      return receipt;
    }
    return { claims, deviceId, sign, send };
  }
  return { viewer, service, profile, authorize };
}

export async function exerciseGraph(db: AuthDatabase) {
  const reader = await graphAccount(db);
  const author = await graphAccount(db);
  const a = reader.viewer;
  const b = author.viewer;
  const old = await reader.authorize([...publishingScopes]);
  const authorKey = await author.authorize();
  const publicationId = randomUUID();
  const post = { publicationId };
  const quoteId = randomUUID();
  await authorKey.send("publication.create", { ...graphBody, ...post });
  const followed = { targetProfileId: b.profileId };
  await expect(old.send("reaction.like", post)).rejects.toMatchObject({ code: "EVENT_UNAUTHORIZED" });
  const key = await reader.authorize([...socialScopes], old.deviceId, old.claims.id);
  const originalLike = key.sign("reaction.like", post);
  const first = await key.send("reaction.like", post);
  const noChange = await key.send("reaction.like", post);
  expect(first.changed).toBe(true);
  expect(noChange.changed).toBe(false);
  expect(await db.select().from(socialOutbox).where(eq(socialOutbox.eventId, noChange.eventId))).toHaveLength(0);
  await key.send("reaction.unlike", post);
  expect(await reader.service.ingest(a.userId, originalLike)).toMatchObject({ eventId: first.eventId, duplicate: true, changed: true });
  expect((await findPublication(db, publicationId, a))?.engagement).toMatchObject({ likes: 0, viewer: { liked: false } });
  await expect(key.send("follow.create", { targetProfileId: a.profileId })).rejects.toMatchObject({ code: "SELF_FOLLOW" });
  await key.send("follow.create", followed);
  expect((await key.send("follow.create", followed)).changed).toBe(false);
  await authorKey.send("follow.create", { targetProfileId: a.profileId });
  expect(await profileGraph(db, b.profileId, a)).toMatchObject({ followers: 1, following: 1, viewer: { following: true, followsViewer: true } });
  expect((await listConnections(db, b.profileId, true, null, a)).items[0]).toMatchObject({ id: a.profileId });
  expect((await listConnections(db, a.profileId, false, null, a)).items[0]).toMatchObject({ id: b.profileId, mutual: true });
  await authorKey.send("repost.create", post);
  expect((await authorKey.send("repost.create", post)).changed).toBe(false);
  const feed = () => activityPage(db, { followedBy: a, viewer: a, cursor: null });
  expect((await feed()).items.filter(({ id }) => id === publicationId)).toHaveLength(2);
  expect((await feed()).items[0].activity?.repostedBy?.id).toBe(b.profileId);
  await authorKey.send("repost.delete", post);
  expect((await feed()).items.filter(({ id }) => id === publicationId)).toHaveLength(1);

  const initialOutbox = await db.$count(socialOutbox);
  await setBookmark(db, a.userId, publicationId, true);
  await setBookmark(db, a.userId, publicationId, true);
  expect((await listBookmarks(db, a.userId, a, null)).items).toHaveLength(1);
  expect((await listBookmarks(db, b.userId, b, null)).items).toEqual([]);
  expect((await findPublication(db, publicationId))?.engagement?.viewer).toBeNull();
  await setPreference(db, a.profileId, "mutes", b.profileId, true);
  expect((await feed()).items).toEqual([]);
  expect((await publicFeed(db, null, a)).items.some(({ id }) => id === publicationId)).toBe(false);
  expect(await findPublication(db, publicationId, a)).toMatchObject({ id: publicationId });
  expect((await preferences(db, b.profileId, "mutes", null)).items).toEqual([]);
  await setPreference(db, a.profileId, "mutes", b.profileId, false);
  await setPreference(db, a.profileId, "blocks", b.profileId, true);
  expect(await db.$count(socialOutbox)).toBe(initialOutbox);
  expect((await preferences(db, a.profileId, "blocks", null)).items[0].id).toBe(b.profileId);
  expect((await preferences(db, b.profileId, "blocks", null)).items).toEqual([]);
  expect((await listBookmarks(db, a.userId, a, null)).items[0].publication).toBeNull();
  await expect(key.send("reaction.like", post)).rejects.toMatchObject({ code: "INTERACTION_UNAVAILABLE" });
  await expect(key.send("repost.create", post)).rejects.toMatchObject({ code: "INTERACTION_UNAVAILABLE" });
  await expect(key.send("reply.create", { ...graphBody, publicationId: randomUUID(), parentPublicationId: publicationId }))
    .rejects.toMatchObject({ code: "INTERACTION_UNAVAILABLE" });
  const quote = { ...graphBody, publicationId: quoteId, quotedPublicationId: publicationId };
  await expect(key.send("publication.quote", quote)).rejects.toMatchObject({ code: "INTERACTION_UNAVAILABLE" });
  await authorKey.send("follow.delete", { targetProfileId: a.profileId });
  await expect(authorKey.send("follow.create", { targetProfileId: a.profileId })).rejects.toMatchObject({ code: "INTERACTION_UNAVAILABLE" });
  expect((await feed()).items).toEqual([]);
  await setPreference(db, a.profileId, "blocks", b.profileId, false);
  expect((await feed()).items.some(({ id }) => id === publicationId)).toBe(true);
  await expect(key.send("publication.quote", { ...quote, quotedPublicationId: randomUUID() })).rejects.toMatchObject({ code: "QUOTE_UNAVAILABLE" });
  await key.send("publication.quote", quote);
  expect((await findPublication(db, quoteId))?.quote?.id).toBe(publicationId);
  expect((await findPublication(db, publicationId))?.engagement?.quotes).toBe(1);
  await authorKey.send("publication.delete", { ...post, expectedVersion: 1 });
  await expect(key.send("reaction.like", post)).rejects.toMatchObject({ code: "TARGET_UNAVAILABLE" });
  expect((await findPublication(db, quoteId))?.quote).toBeNull();
  expect((await listBookmarks(db, a.userId, a, null)).items[0].publication).toBeNull();
  await setBookmark(db, a.userId, publicationId, false);
  expect((await listBookmarks(db, a.userId, a, null)).items).toEqual([]);
  await key.send("publication.delete", { publicationId: quoteId, expectedVersion: 1 });
  expect(await findPublication(db, quoteId)).toBeNull();
  return { userId: a.userId, publicationId };
}

export async function exerciseActivityCursor(db: AuthDatabase) {
  const reader = await graphAccount(db);
  const author = await graphAccount(db);
  const readerKey = await reader.authorize();
  const authorKey = await author.authorize();
  await readerKey.send("follow.create", { targetProfileId: author.profile.id });
  const tied = randomUUID();
  const at = new Date("2026-12-12T00:00:00.000Z");
  const fixtures = Array.from({ length: 20 }, (_, index) => {
    const id = index ? randomUUID() : tied;
    const seq = index + 1;
    const signed = authorKey.sign("publication.create", { ...graphBody, publicationId: id }, seq);
    return { id, seq, signed, eventId: decodeSignedEvent(signed)!.eventId, time: new Date(at.getTime() + index) };
  });
  const sharedPost = fixtures[1].id;
  const signedRepost = authorKey.sign("repost.create", { publicationId: sharedPost }, 21);
  const repostEvent = decodeSignedEvent(signedRepost)!.eventId;
  await db.insert(socialEvents).values([
    ...fixtures.map(({ signed, eventId, seq, time }) => ({
      ...signed, id: eventId, delegationId: authorKey.claims.id, sequence: BigInt(seq), acceptedAt: time,
    })),
    { ...signedRepost, id: repostEvent, delegationId: authorKey.claims.id, sequence: 21n, acceptedAt: at },
  ]);
  await db.insert(publications).values(fixtures.map(({ id, eventId, time }) => ({
    id, authorProfileId: author.profile.id, depth: 0, currentVersion: 1, createdEventId: eventId, latestEventId: eventId,
    createdAt: time, updatedAt: time,
  })));
  await db.insert(publicationVersions).values(fixtures.map(({ id, eventId, time }) => ({
    publicationId: id, version: 1, eventId, createdAt: time, content: graphBody.content,
  })));
  await db.insert(reposts).values({ id: tied, actorProfileId: author.profile.id, publicationId: sharedPost,
    createdEventId: repostEvent, latestEventId: repostEvent, createdAt: at });
  const viewer = reader.viewer;
  const first = await activityPage(db, { viewer, followedBy: viewer, cursor: null });
  expect(first.items).toHaveLength(20);
  expect(first.items.at(-1)?.activity?.id).toBe("repost:" + tied);
  const next = await activityPage(db, { viewer, followedBy: viewer, cursor: decodeActivityCursor(first.nextCursor) });
  expect(next.items.map(({ activity }) => activity?.id)).toEqual(["post:" + tied]);
  expect(next.nextCursor).toBeNull();
  return reader.viewer.userId;
}
