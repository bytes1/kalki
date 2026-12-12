import "server-only";
import { and, eq, lt, notExists, sql } from "drizzle-orm";
import { media, profiles, publicationMedia } from "@/db/schema";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { cidSchema, type ReadyMedia } from "@/lib/publications/contracts";
import { SocialFailure } from "@/lib/social-signing/errors";
import type { MediaStorageProvider } from "./provider";
import type { validateImage } from "./validation";

export async function requireUploadProfile(db: AuthDatabase, userId: string, actor: string | null) {
  const [profile] = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.userId, userId)).limit(1);
  if (!profile) throw new SocialFailure(409, "PROFILE_REQUIRED", "Create a public profile before uploading images.");
  if (profile.id !== actor) throw new SocialFailure(403, "UPLOAD_ACCOUNT_CHANGED", "The active profile changed. Review your upload.");
}

export async function expireAbandonedMedia(db: AuthDatabase, ownerUserId: string) {
  const expired = db.select({ id: media.id }).from(media).where(and(
    eq(media.ownerUserId, ownerUserId), lt(media.expiresAt, sql`clock_timestamp()`),
    sql`${media.status} <> 'expired'`,
    notExists(db.select({ id: publicationMedia.mediaId }).from(publicationMedia).where(eq(publicationMedia.mediaId, media.id))),
  )).orderBy(media.expiresAt).limit(20).for("update", { skipLocked: true });
  await db.update(media).set({ status: "expired" }).where(sql`${media.id} in (${expired})`);
}

export async function storeImage(db: AuthDatabase, provider: MediaStorageProvider, ownerUserId: string,
  image: Awaited<ReturnType<typeof validateImage>>): Promise<ReadyMedia> {
  const { bytes, ...metadata } = image;
  const [candidate] = await db.insert(media).values({
    ...metadata, ownerUserId, provider: "pinata", status: "validating",
    expiresAt: sql`clock_timestamp() + interval '24 hours'`,
  }).returning({ id: media.id });
  try {
    const stored = await provider.uploadPublic(new Uint8Array(bytes), candidate.id);
    await db.update(media).set({ providerFileId: stored.providerFileId }).where(eq(media.id, candidate.id));
    const checked = cidSchema.safeParse(stored.cid);
    if (!checked.success) throw new SocialFailure(502, "INVALID_PROVIDER_CID", "The IPFS provider returned an invalid content identifier.");
    await db.update(media).set({ cid: checked.data }).where(eq(media.id, candidate.id));
    await provider.retrieve({ cid: checked.data, ...metadata });
    const [ready] = await db.update(media).set({ status: "ready", verifiedAt: sql`clock_timestamp()` })
      .where(and(eq(media.id, candidate.id), eq(media.status, "validating"))).returning({ id: media.id });
    if (!ready) throw new SocialFailure(409, "MEDIA_EXPIRED", "This upload expired. Select the image again.");
    return { mediaId: ready.id, cid: checked.data, width: metadata.width, height: metadata.height };
  } catch (error) {
    await db.update(media).set({ status: "failed" })
      .where(and(eq(media.id, candidate.id), eq(media.status, "validating")));
    throw error;
  }
}
