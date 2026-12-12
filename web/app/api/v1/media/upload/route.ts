import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import { readAuthEnvironment } from "@/lib/env/server";
import { requireOrigin, authJson } from "@/lib/auth/http";
import { requireAuthenticatedUser } from "@/lib/auth/current-user";
import { rateLimit } from "@/lib/auth/rate-limit";
import { maxImageBytes } from "@/lib/publications/contracts";
import { boundedBytes } from "@/lib/media/bytes";
import { mediaConfig, pinataProvider } from "@/lib/media/provider";
import { expireAbandonedMedia, requireUploadProfile, storeImage } from "@/lib/media/service";
import { validateImage } from "@/lib/media/validation";
import { SocialFailure } from "@/lib/social-signing/errors";
import { socialError } from "@/lib/social-signing/http";

export async function POST(request: NextRequest) {
  try {
    requireOrigin(request, readAuthEnvironment());
    const { userId } = await requireAuthenticatedUser();
    const config = mediaConfig();
    if (!config) throw new SocialFailure(503, "MEDIA_UNCONFIGURED", "Image publishing is unavailable. Text posts are available.");
    if (request.headers.get("x-kalki-public-ipfs") !== "confirmed") {
      throw new SocialFailure(400, "PUBLIC_UPLOAD_CONFIRMATION", "Confirm public IPFS storage before uploading.");
    }
    const db = getDatabase();
    await requireUploadProfile(db, userId, request.headers.get("x-kalki-actor"));
    await rateLimit(db, "social:media-minute:" + userId, 6, 60);
    await rateLimit(db, "social:media-day:" + userId, 32, 86_400);
    const bytes = await boundedBytes(request.body, request.headers.get("content-length"), maxImageBytes);
    const image = await validateImage(bytes, request.headers.get("content-type"));
    await expireAbandonedMedia(db, userId);
    return authJson({ media: await storeImage(db, pinataProvider(config), userId, image) }, 201);
  } catch (error) {
    return socialError(error);
  }
}
