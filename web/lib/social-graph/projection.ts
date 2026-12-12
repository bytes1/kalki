import "server-only";
import { and, eq, not } from "drizzle-orm";
import { follows, profiles, publicationReactions, reposts } from "@/db/schema";
import type { SocialEvent } from "@/lib/social-signing/contracts";
import { SocialFailure } from "@/lib/social-signing/errors";
import { lockPublicTarget, requireUnblocked, type GraphTransaction } from "./policy";
import { edgeActions, type EdgeAction } from "./contracts";

type EdgeEvent = Extract<SocialEvent, { type: EdgeAction }>;
const types = new Set<string>([...edgeActions.profile, ...edgeActions.publication]);
export function isEdgeEvent(event: SocialEvent): event is EdgeEvent { return types.has(event.type); }

export async function applyEdgeEvent(tx: GraphTransaction, event: EdgeEvent, context: { profileId: string; eventId: string; now: Date }) {
  const { profileId, eventId, now } = context;
  if ("targetProfileId" in event.payload) {
    const { targetProfileId } = event.payload;
    if (targetProfileId === profileId) throw new SocialFailure(400, "SELF_FOLLOW", "You cannot follow your own profile.");
    if (event.type === "follow.delete") {
      const rows = await tx.delete(follows).where(and(eq(follows.followerProfileId, profileId),
        eq(follows.followingProfileId, targetProfileId))).returning({ id: follows.followingProfileId });
      return rows.length > 0;
    }
    await requireUnblocked(tx, profileId, targetProfileId);
    const [target] = await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, targetProfileId));
    if (!target) throw new SocialFailure(404, "PROFILE_NOT_FOUND", "No such profile.");
    const rows = await tx.insert(follows).values({ followerProfileId: profileId, followingProfileId: targetProfileId, eventId, createdAt: now })
      .onConflictDoNothing().returning({ id: follows.followingProfileId });
    return rows.length > 0;
  }
  const { publicationId } = event.payload;
  if (event.type === "reaction.unlike") {
    const rows = await tx.delete(publicationReactions).where(and(eq(publicationReactions.publicationId, publicationId),
      eq(publicationReactions.actorProfileId, profileId), eq(publicationReactions.reactionType, "like"))).returning({ id: publicationReactions.publicationId });
    return rows.length > 0;
  }
  if (event.type === "repost.delete") {
    const rows = await tx.update(reposts).set({ active: false, latestEventId: eventId }).where(and(
      eq(reposts.actorProfileId, profileId), eq(reposts.publicationId, publicationId), reposts.active,
    )).returning({ id: reposts.id });
    return rows.length > 0;
  }
  await lockPublicTarget(tx, profileId, publicationId, "TARGET_UNAVAILABLE", "This publication is unavailable.");
  if (event.type === "reaction.like") {
    const rows = await tx.insert(publicationReactions).values({ actorProfileId: profileId, publicationId, eventId, createdAt: now })
      .onConflictDoNothing().returning({ id: publicationReactions.publicationId });
    return rows.length > 0;
  }
  const rows = await tx.insert(reposts).values({
    actorProfileId: profileId, publicationId, createdEventId: eventId, latestEventId: eventId, createdAt: now,
  }).onConflictDoUpdate({
    target: [reposts.actorProfileId, reposts.publicationId],
    set: { active: true, latestEventId: eventId, createdAt: now },
    setWhere: not(reposts.active),
  }).returning({ id: reposts.id });
  return rows.length > 0;
}
