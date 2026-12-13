import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import { authJson } from "@/lib/auth/http";
import { createRuntimeAnchorService } from "@/lib/anchors/http";
import { socialError } from "@/lib/social-signing/http";
import { SocialFailure } from "@/lib/social-signing/errors";
import { publicId } from "@/lib/social-signing/validation";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ batchId: string }> }) {
  try {
    const { batchId } = await params;
    if (!publicId.safeParse(batchId).success) throw new SocialFailure(404, "BATCH_NOT_FOUND", "No such anchor batch.");
    if (!process.env.DATABASE_URL) throw new SocialFailure(503, "SOCIAL_UNAVAILABLE", "Anchors are unavailable.");
    const { service } = createRuntimeAnchorService(getDatabase());
    return authJson(await service.getBatchManifest(batchId));
  } catch (error) {
    return socialError(error);
  }
}
