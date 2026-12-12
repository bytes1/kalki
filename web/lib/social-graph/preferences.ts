import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { bookmarks, profileBlocks, profileMutes, profiles, publications } from "@/db/schema";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import type { PublicationCursor } from "@/lib/publications/cursor";
import { SocialFailure } from "@/lib/social-signing/errors";
import { beforeCursor, presentPersonPage, publicProfileFields, socialPageSize } from "./queries";
import { lockProfilePair } from "./policy";

const tables = { blocks: profileBlocks, mutes: profileMutes };
export type Preference = keyof typeof tables;

export async function setPreference(db: AuthDatabase, ownerId: string, kind: Preference, targetId: string, active: boolean) {
  if (ownerId === targetId) throw new SocialFailure(400, "SELF_PREFERENCE", "Choose a different profile.");
  const table = tables[kind];
  return db.transaction(async (tx) => {
    if (kind === "blocks") await lockProfilePair(tx, ownerId, targetId);
    if (active) {
      const [target] = await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, targetId));
      if (!target) throw new SocialFailure(404, "PROFILE_NOT_FOUND", "No such profile.");
      await tx.insert(table).values({ ownerId, targetId }).onConflictDoNothing();
    } else {
      await tx.delete(table).where(and(eq(table.ownerId, ownerId), eq(table.targetId, targetId)));
    }
    return { active };
  });
}

export async function preferences(db: AuthDatabase, ownerId: string, kind: Preference, cursor: PublicationCursor | null) {
  const table = tables[kind];
  const rows = await db.select({ ...publicProfileFields, at: table.createdAt }).from(table)
    .innerJoin(profiles, eq(profiles.id, table.targetId))
    .where(and(eq(table.ownerId, ownerId), beforeCursor(table.createdAt, table.targetId, cursor)))
    .orderBy(desc(table.createdAt), desc(table.targetId)).limit(socialPageSize + 1);
  return presentPersonPage(rows, (row) => row);
}

export async function setBookmark(db: AuthDatabase, userId: string, publicationId: string, active: boolean) {
  if (!active) {
    await db.delete(bookmarks).where(and(eq(bookmarks.userId, userId), eq(bookmarks.publicationId, publicationId)));
    return { active };
  }
  return db.transaction(async (tx) => {
    const [target] = await tx.select({ id: publications.id }).from(publications).where(and(
      eq(publications.id, publicationId), eq(publications.status, "active"), eq(publications.visibility, "public"),
    )).for("share");
    if (!target) throw new SocialFailure(404, "PUBLICATION_NOT_FOUND", "No such active publication.");
    await tx.insert(bookmarks).values({ userId, publicationId }).onConflictDoNothing();
    return { active };
  });
}
