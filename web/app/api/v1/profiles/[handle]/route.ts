import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import { authJson } from "@/lib/auth/http";
import { socialError } from "@/lib/social-signing/http";
import { findPublicProfile, SocialFailure } from "@/lib/social-signing/service";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ handle: string }> }) {
  try {
    const { handle } = await params;
    const profile = process.env.DATABASE_URL ? await findPublicProfile(getDatabase(), handle) : null;
    if (!profile) throw new SocialFailure(404, "PROFILE_NOT_FOUND", "No public profile has this username.");
    return authJson({ profile });
  } catch (error) {
    return socialError(error);
  }
}
