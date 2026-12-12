import "server-only";
import { and, desc, eq, exists, lt, or, sql, type SQLWrapper } from "drizzle-orm";
import { bookmarks, follows, profileBlocks, profileMutes, profiles, publicationReactions, publications, reposts } from "@/db/schema";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { encodeCursor, type PublicationCursor } from "@/lib/publications/cursor";
import { ownerPreference } from "./policy";

export type Viewer = { userId: string; profileId: string };
export const socialPageSize = 20;
export const publicProfileFields = { id: profiles.id, handle: profiles.handle, displayName: profiles.displayName, bio: profiles.bio };
export const publicAuthorFields = { id: profiles.id, handle: profiles.handle, displayName: profiles.displayName };

export function beforeCursor(time: SQLWrapper, id: SQLWrapper, cursor: PublicationCursor | null) {
  if (!cursor) return undefined;
  const at = new Date(cursor.at);
  return or(lt(time, at), and(eq(time, at), lt(id, cursor.id)));
}

export async function viewerFor(db: AuthDatabase, userId: string | undefined): Promise<Viewer | null> {
  if (!userId) return null;
  const [profile] = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.userId, userId)).limit(1);
  return profile ? { userId, profileId: profile.id } : null;
}

export function followsProfile(db: AuthDatabase, follower: string | SQLWrapper, target: string | SQLWrapper) {
  return exists(db.select({ id: follows.followingProfileId }).from(follows)
    .where(and(eq(follows.followerProfileId, follower), eq(follows.followingProfileId, target))));
}

export function engagementColumns(db: AuthDatabase, viewer: Viewer | null) {
  return {
    likes: sql<number>`(select count(*) from ${publicationReactions}
      where ${publicationReactions.publicationId} = ${publications.id} and ${publicationReactions.reactionType} = 'like')`.mapWith(Number),
    repostCount: sql<number>`(select count(*) from ${reposts}
      where ${reposts.publicationId} = ${publications.id} and ${reposts.active})`.mapWith(Number),
    quotes: sql<number>`(select count(*) from ${publications} as q
      where q.quoted_publication_id = ${publications.id} and q.status = 'active' and q.visibility = 'public')`.mapWith(Number),
    liked: viewer ? exists(db.select({ id: publicationReactions.publicationId }).from(publicationReactions)
      .where(and(eq(publicationReactions.publicationId, publications.id), eq(publicationReactions.actorProfileId, viewer.profileId),
        eq(publicationReactions.reactionType, "like")))) : sql`false`,
    reposted: viewer ? exists(db.select({ id: reposts.id }).from(reposts).where(and(reposts.active,
      eq(reposts.publicationId, publications.id), eq(reposts.actorProfileId, viewer.profileId)))) : sql`false`,
    bookmarked: viewer ? exists(db.select({ id: bookmarks.publicationId }).from(bookmarks)
      .where(and(eq(bookmarks.publicationId, publications.id), eq(bookmarks.userId, viewer.userId)))) : sql`false`,
    followsAuthor: viewer ? followsProfile(db, viewer.profileId, publications.authorProfileId) : sql`false`,
  };
}

export async function profileGraph(db: AuthDatabase, id: string, viewer: Viewer | null) {
  const [row] = await db.select({
    followers: sql<number>`(select count(*) from ${follows} where ${follows.followingProfileId} = ${profiles.id})`.mapWith(Number),
    following: sql<number>`(select count(*) from ${follows} where ${follows.followerProfileId} = ${profiles.id})`.mapWith(Number),
    viewerFollows: viewer ? followsProfile(db, viewer.profileId, profiles.id) : sql`false`,
    followsViewer: viewer ? followsProfile(db, profiles.id, viewer.profileId) : sql`false`,
    blocked: viewer ? ownerPreference(db, profileBlocks, viewer.profileId, id) : sql`false`,
    muted: viewer ? ownerPreference(db, profileMutes, viewer.profileId, id) : sql`false`,
  }).from(profiles).where(eq(profiles.id, id));
  if (!row) return null;
  return {
    followers: row.followers, following: row.following,
    viewer: viewer ? { following: Boolean(row.viewerFollows), followsViewer: Boolean(row.followsViewer),
      blocked: Boolean(row.blocked), muted: Boolean(row.muted) } : null,
  };
}

export async function listConnections(db: AuthDatabase, id: string, incoming: boolean, cursor: PublicationCursor | null, viewer: Viewer | null) {
  const owner = incoming ? follows.followingProfileId : follows.followerProfileId;
  const other = incoming ? follows.followerProfileId : follows.followingProfileId;
  const rows = await db.select({
    ...publicProfileFields, at: follows.createdAt,
    following: viewer ? followsProfile(db, viewer.profileId, profiles.id) : sql`false`,
    followsViewer: viewer ? followsProfile(db, profiles.id, viewer.profileId) : sql`false`,
  }).from(follows).innerJoin(profiles, eq(profiles.id, other))
    .where(and(eq(owner, id), beforeCursor(follows.createdAt, other, cursor)))
    .orderBy(desc(follows.createdAt), desc(other)).limit(socialPageSize + 1);
  return presentPersonPage(rows, ({ followsViewer, following, ...fields }) => ({
    ...fields, following: Boolean(following), mutual: Boolean(following && followsViewer),
  }));
}

export function presentPersonPage<T extends { id: string; at: Date }, R extends { id: string; at: Date }>(
  rows: T[], map: (row: T) => R,
) {
  const items = rows.slice(0, socialPageSize).map(map).map(({ at, ...row }) => ({ ...row, at: at.toISOString() }));
  const last = items.at(-1);
  return { items, nextCursor: rows.length > socialPageSize && last ? encodeCursor({ at: last.at, id: last.id }) : null };
}
