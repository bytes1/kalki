import type { NextRequest } from "next/server";
import { and, eq, exists, sql } from "drizzle-orm";
import { getDatabase } from "@/db";
import { media, publicationMedia } from "@/db/schema";
import { withSocialAccount } from "@/lib/social-signing/http";
import { SocialFailure } from "@/lib/social-signing/errors";
import { publicId } from "@/lib/social-signing/validation";

export function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withSocialAccount(request, null, async (_service, identity) => {
    const id = publicId.safeParse((await params).id);
    if (!id.success) throw new SocialFailure(404, "MEDIA_NOT_FOUND", "No such upload.");
    const db = getDatabase();
    const [row] = await db.select({
      id: media.id, status: media.status, width: media.width, height: media.height, cid: media.cid,
      usable: sql<boolean>`(${media.expiresAt} > clock_timestamp() or ${exists(db.select({ id: publicationMedia.mediaId }).from(publicationMedia).where(eq(publicationMedia.mediaId, media.id)))})`,
    }).from(media).where(and(eq(media.id, id.data), eq(media.ownerUserId, identity.userId))).limit(1);
    if (!row) throw new SocialFailure(404, "MEDIA_NOT_FOUND", "No such upload.");
    const status = row.usable ? row.status : "expired";
    return { media: { id: row.id, status, ...(status === "ready" ? { width: row.width, height: row.height, cid: row.cid } : {}) } };
  });
}
