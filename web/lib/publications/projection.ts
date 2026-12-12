import "server-only";
import { and, eq, exists, inArray, sql } from "drizzle-orm";
import { media, publicationMedia, publications, publicationVersions } from "@/db/schema";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import type { SocialEvent } from "@/lib/social-signing/contracts";
import { SocialFailure } from "@/lib/social-signing/errors";
import { maxThreadDepth, type AttachmentReference } from "./contracts";
import { lockPublicTarget } from "@/lib/social-graph/policy";
import type { EdgeAction } from "@/lib/social-graph/contracts";

type Transaction = Parameters<Parameters<AuthDatabase["transaction"]>[0]>[0];
type PublicationEvent = Exclude<SocialEvent, { type: "profile.update" | EdgeAction }>;

async function verifyAttachments(tx: Transaction, userId: string, attachments: AttachmentReference[], now: Date) {
  if (!attachments.length) return;
  const rows = await tx.select({
    id: media.id, cid: media.cid, status: media.status, expiresAt: media.expiresAt,
    retained: exists(tx.select({ id: publicationMedia.mediaId }).from(publicationMedia)
      .where(eq(publicationMedia.mediaId, media.id))),
  }).from(media).where(and(eq(media.ownerUserId, userId), inArray(media.id, attachments.map((item) => item.mediaId))))
    .orderBy(media.id).for("update");
  if (attachments.some((attachment) => !rows.some((row) =>
    row.id === attachment.mediaId && row.cid === attachment.cid && row.status === "ready" &&
    (row.retained || row.expiresAt > now),
  ))) {
    throw new SocialFailure(409, "MEDIA_UNAVAILABLE", "An attachment is unavailable. Remove it or upload it again.");
  }
}

export async function applyPublicationEvent(tx: Transaction, event: PublicationEvent, context: {
  userId: string; profileId: string; eventId: string; now: Date;
}) {
  const { userId, profileId, eventId, now } = context;
  const { publicationId } = event.payload;
  let version = 1;

  if (event.type === "publication.create" || event.type === "reply.create" || event.type === "publication.quote") {
    let parentId: string | null = null;
    let rootId: string | null = null;
    let quotedPublicationId: string | null = null;
    let depth = 0;
    if (event.type === "reply.create") {
      parentId = event.payload.parentPublicationId;
      if (publicationId === parentId) throw new SocialFailure(400, "INVALID_THREAD", "A reply cannot reference itself.");
      const parent = await lockPublicTarget(tx, profileId, parentId, "PARENT_UNAVAILABLE", "This publication can no longer receive replies.");
      rootId = parent.rootId ?? parent.id;
      depth = parent.depth + 1;
      if (depth > maxThreadDepth) throw new SocialFailure(409, "THREAD_DEPTH", "This conversation reached its reply depth limit.");
      if (rootId === publicationId) throw new SocialFailure(400, "INVALID_THREAD", "Invalid thread relationship.");
    }
    if (event.type === "publication.quote") {
      quotedPublicationId = event.payload.quotedPublicationId;
      if (quotedPublicationId === publicationId) throw new SocialFailure(400, "INVALID_QUOTE", "A quote cannot reference itself.");
      await lockPublicTarget(tx, profileId, quotedPublicationId, "QUOTE_UNAVAILABLE", "This publication cannot be quoted.");
    }
    const [created] = await tx.insert(publications).values({
      id: publicationId, authorProfileId: profileId, parentId, rootId, quotedPublicationId, depth, currentVersion: version,
      createdEventId: eventId, latestEventId: eventId, createdAt: now, updatedAt: now,
    }).onConflictDoNothing().returning({ id: publications.id });
    if (!created) throw new SocialFailure(409, "PUBLICATION_EXISTS", "This publication ID is already in use.");
  } else {
    const [current] = await tx.select().from(publications).where(and(
      eq(publications.id, publicationId), eq(publications.authorProfileId, profileId),
    )).for("update");
    if (!current) throw new SocialFailure(404, "PUBLICATION_NOT_FOUND", "No matching publication belongs to this profile.");
    if (current.status !== "active") throw new SocialFailure(409, "PUBLICATION_DELETED", "This publication has been deleted.");
    if (current.currentVersion !== event.payload.expectedVersion) {
      throw new SocialFailure(409, "VERSION_CONFLICT", "This publication changed. Reload its current version and review your draft.");
    }
    version = current.currentVersion + 1;
    await tx.update(publications).set({
      currentVersion: version, latestEventId: eventId,
      updatedAt: sql`greatest(${publications.updatedAt}, ${now.toISOString()}::timestamptz)`,
      ...(event.type === "publication.delete" ? { status: "tombstoned", deletedAt: now } : {}),
    }).where(eq(publications.id, publicationId));
  }

  const payload = event.type === "publication.delete" ? null : event.payload;
  if (payload) await verifyAttachments(tx, userId, payload.attachments, now);
  await tx.insert(publicationVersions).values({
    publicationId, version, eventId, createdAt: now, content: payload?.content ?? null, contentWarning: payload?.contentWarning ?? null,
  });
  if (payload?.attachments.length) {
    await tx.insert(publicationMedia).values(payload.attachments.map(({ mediaId, position, altText }) => ({
      publicationId, version, mediaId, position, altText,
    })));
  }
}
