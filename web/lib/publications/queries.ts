import "server-only";
import { and, asc, desc, eq, exists, gt, inArray, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { media, profiles, publicationMedia, publications, publicationVersions } from "@/db/schema";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import type { PublicationList, PublicationPage, PublicMedia, PublicPublication } from "./contracts";
import { encodeCursor, type PublicationCursor } from "./cursor";
import { engagementColumns, publicAuthorFields, type Viewer } from "@/lib/social-graph/queries";
import { timelineVisible, unblocked } from "@/lib/social-graph/policy";
import { publicationAnchorMap } from "@/lib/anchors/service";

const pageSize = 20;
const children = alias(publications, "children");
const attachmentRows = alias(publicationMedia, "current_media");

function visibleThreadEntries(db: AuthDatabase) {
  return and(eq(publications.visibility, "public"), or(
    eq(publications.status, "active"),
    exists(db.select({ id: children.id }).from(children)
      .where(and(eq(children.parentId, publications.id), eq(children.visibility, "public")))),
  ));
}

function selectPublications(db: AuthDatabase, viewer: Viewer | null) {
  return db.select({
    id: publications.id, parentId: publications.parentId, rootId: publications.rootId, depth: publications.depth,
    status: publications.status, version: publications.currentVersion,
    quoteId: publications.quotedPublicationId,
    createdAt: publications.createdAt, updatedAt: publications.updatedAt,
    author: { id: profiles.id, handle: profiles.handle, displayName: profiles.displayName },
    text: publicationVersions.content, contentWarning: publicationVersions.contentWarning,
    ...engagementColumns(db, viewer),
    confirmedAdaTips: sql<string>`coalesce((select sum(r.amount) from payment_intents p
      join payment_receipts r on r.intent_id = p.id
      where p.publication_id = ${publications.id} and p.status = 'confirmed' and r.asset = 'lovelace'), 0)::text`,
    replies: sql<number>`(select count(*) from ${publications} as ${sql.identifier("children")}
      where ${and(eq(children.parentId, publications.id), eq(children.visibility, "public"), eq(children.status, "active"))})`.mapWith(Number),
  }).from(publications).innerJoin(profiles, eq(profiles.id, publications.authorProfileId))
    .innerJoin(publicationVersions, and(
      eq(publicationVersions.publicationId, publications.id), eq(publicationVersions.version, publications.currentVersion),
    ));
}

type PublicRow = Awaited<ReturnType<typeof selectPublications>>[number];

async function present(db: AuthDatabase, rows: PublicRow[], viewer: Viewer | null, personalized = false): Promise<PublicPublication[]> {
  const ids = rows.filter(({ status }) => status === "active").map(({ id }) => id);
  const attachments = ids.length ? await db.select({
    publicationId: publicationMedia.publicationId, mediaId: media.id, position: publicationMedia.position,
    altText: publicationMedia.altText, cid: media.cid, width: media.width, height: media.height,
  }).from(publicationMedia).innerJoin(media, eq(media.id, publicationMedia.mediaId))
    .innerJoin(publications, and(eq(publications.id, publicationMedia.publicationId), eq(publications.currentVersion, publicationMedia.version)))
    .where(and(inArray(publications.id, ids), eq(publications.status, "active"), eq(publications.visibility, "public"),
      eq(media.status, "ready"), isNotNull(media.cid))).orderBy(publicationMedia.position) : [];
  const grouped = new Map<string, PublicMedia[]>();
  for (const { publicationId, cid, ...fields } of attachments) {
    if (!cid) continue;
    const list = grouped.get(publicationId) ?? [];
    list.push({ ...fields, cid });
    grouped.set(publicationId, list);
  }
  const quoteIds = rows.flatMap(({ status, quoteId }) => status === "active" && quoteId ? [quoteId] : []);
  const previews = quoteIds.length ? await db.select({
    id: publications.id, author: publicAuthorFields,
    text: sql<string | null>`case when ${publicationVersions.contentWarning} is null then left(${publicationVersions.content}, 280) end`,
    contentWarning: publicationVersions.contentWarning,
  }).from(publications).innerJoin(profiles, eq(profiles.id, publications.authorProfileId))
    .innerJoin(publicationVersions, and(eq(publicationVersions.publicationId, publications.id),
      eq(publicationVersions.version, publications.currentVersion)))
    .where(and(publicActive, inArray(publications.id, quoteIds),
      personalized ? timelineVisible(db, viewer?.profileId ?? null, publications.authorProfileId)
        : viewer ? unblocked(db, viewer.profileId, publications.authorProfileId) : undefined)) : [];
  const quotesById = new Map(previews.map((preview) => [preview.id, preview]));
  const anchorsById = await publicationAnchorMap(db, ids);
  return rows.map(({ status, createdAt, updatedAt, text, contentWarning, quoteId, likes, repostCount, quotes,
    liked, reposted, bookmarked, followsAuthor, ...fields }) => ({
    ...fields, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString(), deleted: status === "tombstoned",
    text: status === "active" ? text : null, contentWarning: status === "active" ? contentWarning : null,
    media: grouped.get(fields.id) ?? [],
    ...(status === "active" && anchorsById.has(fields.id) ? { anchor: anchorsById.get(fields.id) } : {}),
    ...(quoteId && status === "active" ? { quote: quotesById.get(quoteId) ?? null } : {}),
    engagement: { likes: status === "active" ? likes : 0, reposts: status === "active" ? repostCount : 0,
      quotes: status === "active" ? quotes : 0, viewer: viewer ? {
        liked: Boolean(liked), reposted: Boolean(reposted), bookmarked: Boolean(bookmarked), followsAuthor: Boolean(followsAuthor),
      } : null },
  }));
}

export async function findPublication(db: AuthDatabase, id: string, viewer: Viewer | null = null) {
  const rows = await selectPublications(db, viewer).where(and(eq(publications.id, id), visibleThreadEntries(db))).limit(1);
  return (await present(db, rows, viewer))[0] ?? null;
}

export async function findActivePublications(db: AuthDatabase, ids: string[], viewer: Viewer | null, personalized = false) {
  if (!ids.length) return [];
  const rows = await selectPublications(db, viewer).where(and(publicActive, inArray(publications.id, ids),
    personalized ? timelineVisible(db, viewer?.profileId ?? null, publications.authorProfileId) : undefined));
  return present(db, rows, viewer, personalized);
}

async function page(db: AuthDatabase, filter: SQL | undefined, cursor: PublicationCursor | null, viewer: Viewer | null, chronological = false, personalized = false): Promise<PublicationPage> {
  const compare = chronological ? gt : lt;
  const order = chronological ? asc : desc;
  const boundary = cursor ? or(
    compare(publications.createdAt, new Date(cursor.at)),
    and(eq(publications.createdAt, new Date(cursor.at)), compare(publications.id, cursor.id)),
  ) : undefined;
  const rows = await selectPublications(db, viewer).where(and(filter, boundary))
    .orderBy(order(publications.createdAt), order(publications.id)).limit(pageSize + 1);
  const items = await present(db, rows.slice(0, pageSize), viewer, personalized);
  const last = items.at(-1);
  const nextCursor = rows.length > pageSize && last ? encodeCursor({ at: last.createdAt, id: last.id }) : null;
  return { items, nextCursor };
}

export const publicActive = and(eq(publications.visibility, "public"), eq(publications.status, "active"));

export function publicFeed(db: AuthDatabase, cursor: PublicationCursor | null, viewer: Viewer | null = null) {
  return page(db, and(publicActive, isNull(publications.parentId), timelineVisible(db, viewer?.profileId ?? null, publications.authorProfileId)), cursor, viewer, false, true);
}

export function profilePublications(db: AuthDatabase, actor: string, list: Exclude<PublicationList, "reposts">, cursor: PublicationCursor | null, viewer: Viewer | null = null) {
  const mode = {
    posts: isNull(publications.parentId),
    replies: isNotNull(publications.parentId),
    media: exists(db.select({ id: attachmentRows.mediaId }).from(attachmentRows).where(and(
      eq(attachmentRows.publicationId, publications.id), eq(attachmentRows.version, publications.currentVersion),
    ))),
  };
  return page(db, and(publicActive, eq(publications.authorProfileId, actor), mode[list]), cursor, viewer);
}

export async function publicationReplies(db: AuthDatabase, parentId: string, cursor: PublicationCursor | null, viewer: Viewer | null = null) {
  const [parent] = await db.select({ id: publications.id }).from(publications)
    .where(and(eq(publications.id, parentId), visibleThreadEntries(db))).limit(1);
  if (!parent) return null;
  return page(db, and(eq(publications.parentId, parentId), visibleThreadEntries(db)), cursor, viewer, true);
}

export function publicMediaCondition(db: AuthDatabase, id: string) {
  return exists(db.select({ id: publicationMedia.mediaId }).from(publicationMedia).innerJoin(publications,
    and(eq(publications.id, publicationMedia.publicationId), eq(publications.currentVersion, publicationMedia.version)))
    .where(and(eq(publicationMedia.mediaId, id), publicActive, sql`${publicationMedia.mediaId} = ${media.id}`)));
}
