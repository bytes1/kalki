import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import { authJson } from "@/lib/auth/http";
import { createRuntimeAnchorService } from "@/lib/anchors/http";
import { socialError } from "@/lib/social-signing/http";
import { SocialFailure } from "@/lib/social-signing/errors";
import { publicId } from "@/lib/social-signing/validation";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!publicId.safeParse(id).success) {
      throw new SocialFailure(404, "PUBLICATION_NOT_FOUND", "No such publication.");
    }
    if (!process.env.DATABASE_URL) throw new SocialFailure(503, "SOCIAL_UNAVAILABLE", "Verification is unavailable.");
    const refresh = request.nextUrl.searchParams.get("refresh") === "1";
    const { service } = createRuntimeAnchorService(getDatabase());
    return authJson(await service.verifyPublicationCurrentVersion(id, { refreshOnchain: refresh }));
  } catch (error) {
    return socialError(error);
  }
}
