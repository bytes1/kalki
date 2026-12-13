import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import { authJson, requireOrigin } from "@/lib/auth/http";
import { rateLimit } from "@/lib/auth/rate-limit";
import { readAuthEnvironment } from "@/lib/env/server";
import { createRuntimeOnchainService } from "@/lib/onchain-identity/http";
import { handleFormat, normalizeHandle } from "@/lib/social-signing/contracts";
import { socialError } from "@/lib/social-signing/http";
import { findPublicProfile, SocialFailure } from "@/lib/social-signing/service";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ handle: string }> }) {
  try {
    const { handle } = await params;
    if (!process.env.DATABASE_URL) return authJson({ identity: null });
    const db = getDatabase();
    const profile = await findPublicProfile(db, handle);
    if (!profile) throw new SocialFailure(404, "PROFILE_NOT_FOUND", "No public profile has this username.");
    const { service } = createRuntimeOnchainService(db);
    const identity = await service.publicIdentity(profile.handle, { forceFresh: false });
    return authJson({ identity });
  } catch (error) {
    return socialError(error);
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ handle: string }> }) {
  try {
    const config = readAuthEnvironment();
    requireOrigin(request, config);
    const { handle } = await params;
    const normalized = handleFormat.safeParse(normalizeHandle(handle));
    if (!normalized.success) throw new SocialFailure(404, "PROFILE_NOT_FOUND", "No public profile has this username.");
    if (!process.env.DATABASE_URL) {
      throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "On-chain verification is unavailable.");
    }
    const db = getDatabase();
    await rateLimit(db, "onchain:verify:" + normalized.data, 12, 60);
    const profile = await findPublicProfile(db, normalized.data);
    if (!profile) throw new SocialFailure(404, "PROFILE_NOT_FOUND", "No public profile has this username.");
    const { service } = createRuntimeOnchainService(db);
    const identity = await service.publicIdentity(profile.handle, { forceFresh: true });
    return authJson({ identity });
  } catch (error) {
    return socialError(error);
  }
}
