import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import { authJson } from "@/lib/auth/http";
import { sha256Hex } from "@/lib/anchors/contracts";
import { createRuntimeAnchorService } from "@/lib/anchors/http";
import { socialError } from "@/lib/social-signing/http";
import { SocialFailure } from "@/lib/social-signing/errors";

export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  try {
    const { eventId } = await params;
    if (!sha256Hex.safeParse(eventId).success) {
      throw new SocialFailure(404, "EVENT_NOT_FOUND", "Invalid signed event identifier.");
    }
    if (!process.env.DATABASE_URL) throw new SocialFailure(503, "SOCIAL_UNAVAILABLE", "Event verification is unavailable.");
    const refresh = request.nextUrl.searchParams.get("refresh") === "1";
    const { service } = createRuntimeAnchorService(getDatabase());
    return authJson(await service.verifyEventById(eventId, { refreshOnchain: refresh }));
  } catch (error) {
    return socialError(error);
  }
}
