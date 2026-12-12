import "server-only";
import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import { getCurrentUser } from "@/lib/auth/current-user";
import { withSocialAccount } from "@/lib/social-signing/http";
import { SocialFailure } from "@/lib/social-signing/errors";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { viewerFor, type Viewer } from "./queries";

export async function optionalViewer(db: AuthDatabase) {
  return viewerFor(db, (await getCurrentUser())?.userId);
}

export function privateGraph(request: NextRequest, write: boolean, action: (db: AuthDatabase, userId: string, viewer: Viewer | null) => Promise<object>) {
  return withSocialAccount(request, write ? { action: "private-graph", count: 60 } : null, async (_service, identity) => {
    if (write && request.body) throw new SocialFailure(400, "UNEXPECTED_BODY", "This operation does not use a request body.");
    const db = getDatabase();
    return action(db, identity.userId, await viewerFor(db, identity.userId));
  });
}

export function requireGraphProfile(viewer: Viewer | null) {
  if (!viewer) throw new SocialFailure(409, "PROFILE_REQUIRED", "Create a public profile first.");
  return viewer.profileId;
}
