import "server-only";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { bookmarks, profiles, publications, reposts } from "@/db/schema";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { decodeCursor, encodeCursor, type PublicationCursor } from "@/lib/publications/cursor";
import { SocialFailure } from "@/lib/social-signing/errors";
import { findActivePublications, publicActive } from "@/lib/publications/queries";
import type { PublicationPage } from "@/lib/publications/contracts";
import type { BookmarkList } from "./contracts";
import { beforeCursor, followsProfile, publicAuthorFields, socialPageSize, type Viewer } from "./queries";
import { timelineVisible, unblocked } from "./policy";

type ActivityCursor = PublicationCursor & { kind: "post" | "repost" };

export function decodeActivityCursor(value: string | null): ActivityCursor | null {
  if (value === null) return null;
  const [kind, cursor, extra] = value.split(".");
  if ((kind !== "post" && kind !== "repost") || !cursor || extra !== undefined) {
    throw new SocialFailure(400, "INVALID_CURSOR", "This activity cursor is invalid.");
  }
  return { ...decodeCursor(cursor)!, kind };
}

export async function activityPage(db: AuthDatabase, options: { followedBy?: Viewer; repostsBy?: string; viewer: Viewer | null; cursor: ActivityCursor | null }): Promise<PublicationPage> {
  const { viewer, cursor, followedBy, repostsBy } = options;
  const shownAuthor = timelineVisible(db, viewer?.profileId ?? null, publications.authorProfileId);
  const before = beforeCursor(reposts.createdAt, reposts.id, cursor);
  const shared = db.select({
    id: sql<string>`${reposts.id}`.as("activity_id"),
    at: sql<Date>`${reposts.createdAt}`.mapWith(reposts.createdAt).as("activity_at"),
    postId: sql<string>`${reposts.publicationId}`.as("post_id"),
    rank: sql<number>`1`.as("activity_rank"),
    repostedBy: sql<string | null>`${reposts.actorProfileId}`.as("reposted_by"),
  }).from(reposts).innerJoin(publications, eq(publications.id, reposts.publicationId)).where(and(
    reposts.active, publicActive, shownAuthor, before, timelineVisible(db, viewer?.profileId ?? null, reposts.actorProfileId),
    followedBy ? followsProfile(db, followedBy.profileId, reposts.actorProfileId) : repostsBy ? eq(reposts.actorProfileId, repostsBy) : sql`false`,
  ));
  const authored = db.select({
    id: sql<string>`${publications.id}`.as("activity_id"),
    at: sql<Date>`${publications.createdAt}`.mapWith(publications.createdAt).as("activity_at"),
    postId: sql<string>`${publications.id}`.as("post_id"),
    rank: sql<number>`0`.as("activity_rank"),
    repostedBy: sql<string | null>`null::uuid`.as("reposted_by"),
  }).from(publications).where(and(
    publicActive, isNull(publications.parentId), shownAuthor, cursor && cursor.kind === "repost"
      ? or(beforeCursor(publications.createdAt, publications.id, cursor),
        and(eq(publications.createdAt, new Date(cursor.at)), eq(publications.id, cursor.id)))
      : beforeCursor(publications.createdAt, publications.id, cursor),
    followedBy ? followsProfile(db, followedBy.profileId, publications.authorProfileId) : sql`false`,
  ));
  const activity = (followedBy ? authored.unionAll(shared) : shared).as("activity");
  const rows = await db.select().from(activity).orderBy(desc(activity.at), desc(activity.id), desc(activity.rank)).limit(socialPageSize + 1);
  const window = rows.slice(0, socialPageSize);
  const reposters = [...new Set(window.flatMap(({ repostedBy }) => repostedBy ? [repostedBy] : []))];
  const [content, authors] = await Promise.all([
    findActivePublications(db, window.map(({ postId }) => postId), viewer, true),
    reposters.length ? db.select(publicAuthorFields).from(profiles).where(inArray(profiles.id, reposters)) : [],
  ]);
  const byPost = new Map(content.map((item) => [item.id, item]));
  const byAuthor = new Map(authors.map((author) => [author.id, author]));
  const items = window.flatMap(({ id, at, postId, repostedBy, rank }) => {
    const post = byPost.get(postId);
    const author = repostedBy ? byAuthor.get(repostedBy) : undefined;
    return post ? [{ ...post, activity: { id: (rank ? "repost:" : "post:") + id, at: at.toISOString(), ...(author && { repostedBy: author }) } }] : [];
  });
  const last = window.at(-1);
  return { items, nextCursor: rows.length > socialPageSize && last
    ? (last.rank ? "repost." : "post.") + encodeCursor({ at: last.at.toISOString(), id: last.id }) : null };
}

export async function listBookmarks(db: AuthDatabase, userId: string, viewer: Viewer | null, cursor: PublicationCursor | null): Promise<BookmarkList> {
  const rows = await db.select({
    id: bookmarks.publicationId, at: bookmarks.createdAt,
    visible: viewer ? unblocked(db, viewer.profileId, publications.authorProfileId)! : sql`true`,
  }).from(bookmarks).innerJoin(publications, eq(publications.id, bookmarks.publicationId))
    .where(and(eq(bookmarks.userId, userId), beforeCursor(bookmarks.createdAt, bookmarks.publicationId, cursor)))
    .orderBy(desc(bookmarks.createdAt), desc(bookmarks.publicationId)).limit(socialPageSize + 1);
  const window = rows.slice(0, socialPageSize);
  const posts = await findActivePublications(db, window.filter(({ visible }) => visible).map(({ id }) => id), viewer);
  const byId = new Map(posts.map((post) => [post.id, post]));
  const items = window.map(({ id, at }) => ({ id, at: at.toISOString(), publication: byId.get(id) ?? null }));
  const last = items.at(-1);
  return { items, nextCursor: rows.length > socialPageSize && last ? encodeCursor({ at: last.at, id: last.id }) : null };
}
