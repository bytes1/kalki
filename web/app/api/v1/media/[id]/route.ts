import { and, eq } from "drizzle-orm";
import { media } from "@/db/schema";
import { mediaConfig, pinataProvider } from "@/lib/media/provider";
import { publicationDatabase } from "@/lib/publications/http";
import { publicMediaCondition } from "@/lib/publications/queries";
import { publicId } from "@/lib/social-signing/validation";
import { SocialFailure } from "@/lib/social-signing/errors";
import { socialError } from "@/lib/social-signing/http";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = publicId.safeParse((await params).id);
    if (!id.success) throw new SocialFailure(404, "MEDIA_NOT_FOUND", "No such public image.");
    const db = publicationDatabase();
    const [row] = await db.select({
      cid: media.cid, sizeBytes: media.sizeBytes, contentSha256: media.contentSha256,
    }).from(media).where(and(eq(media.id, id.data), eq(media.status, "ready"), publicMediaCondition(db, id.data))).limit(1);
    if (!row?.cid) throw new SocialFailure(404, "MEDIA_NOT_FOUND", "No such public image.");
    const config = mediaConfig();
    if (!config) throw new SocialFailure(503, "MEDIA_UNCONFIGURED", "Image retrieval is temporarily unavailable.");
    const bytes = await pinataProvider(config).retrieve({ ...row, cid: row.cid });
    return new Response(new Uint8Array(bytes), { headers: {
      "Content-Type": "image/webp", "Content-Length": String(bytes.byteLength), "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; sandbox",
    } });
  } catch (error) {
    return socialError(error);
  }
}
