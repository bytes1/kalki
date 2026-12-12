import "server-only";
import { and, eq, exists, notExists, or, sql, type SQLWrapper } from "drizzle-orm";
import { profileBlocks, profileMutes, publications } from "@/db/schema";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { SocialFailure } from "@/lib/social-signing/errors";

export type GraphTransaction = Parameters<Parameters<AuthDatabase["transaction"]>[0]>[0];
type QueryDatabase = AuthDatabase | GraphTransaction;
type Person = string | SQLWrapper;

function pair(left: Person, right: Person) {
  return or(
    and(eq(profileBlocks.ownerId, left), eq(profileBlocks.targetId, right)),
    and(eq(profileBlocks.ownerId, right), eq(profileBlocks.targetId, left)),
  );
}

export function unblocked(db: QueryDatabase, viewer: string, target: Person) {
  return notExists(db.select({ owner: profileBlocks.ownerId }).from(profileBlocks).where(pair(viewer, target)));
}

export function timelineVisible(db: QueryDatabase, viewer: string | null, target: Person) {
  if (!viewer) return undefined;
  return and(unblocked(db, viewer, target), notExists(
    db.select({ owner: profileMutes.ownerId }).from(profileMutes)
      .where(and(eq(profileMutes.ownerId, viewer), eq(profileMutes.targetId, target))),
  ));
}

export function lockProfilePair(tx: GraphTransaction, left: string, right: string) {
  const key = "kalki.social.pair:" + [left, right].sort().join(":");
  return tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

export async function requireUnblocked(tx: GraphTransaction, actor: string, target: string) {
  if (actor === target) return;
  await lockProfilePair(tx, actor, target);
  const [blocked] = await tx.select({ owner: profileBlocks.ownerId }).from(profileBlocks).where(pair(actor, target)).limit(1);
  if (blocked) throw new SocialFailure(403, "INTERACTION_UNAVAILABLE", "Interaction with this profile is unavailable.");
}

export async function lockPublicTarget(tx: GraphTransaction, actor: string, id: string, code: string, message: string) {
  // Authorship is immutable. Take the pair lock before locking the target publication.
  const [target] = await tx.select({ author: publications.authorProfileId }).from(publications).where(eq(publications.id, id));
  if (!target) throw new SocialFailure(409, code, message);
  await requireUnblocked(tx, actor, target.author);
  const [row] = await tx.select().from(publications).where(eq(publications.id, id)).for("update");
  if (!row || row.status !== "active" || row.visibility !== "public") throw new SocialFailure(409, code, message);
  return row;
}

export function ownerPreference(db: QueryDatabase, table: typeof profileBlocks | typeof profileMutes, owner: string, target: string) {
  return exists(db.select({ target: table.targetId }).from(table).where(and(eq(table.ownerId, owner), eq(table.targetId, target))));
}
