import type { NextRequest } from "next/server";
import { z } from "zod";
import { findPublicProfile } from "@/lib/social-signing/service";
import { SocialFailure } from "@/lib/social-signing/errors";
import { publicationLists } from "@/lib/publications/contracts";
import { decodeCursor } from "@/lib/publications/cursor";
import { publicQuery } from "@/lib/publications/http";
import { profilePublications } from "@/lib/publications/queries";
import { optionalViewer } from "@/lib/social-graph/http";
import { activityPage, decodeActivityCursor } from "@/lib/social-graph/timeline";

export function GET(request: NextRequest, { params }: { params: Promise<{ handle: string }> }) {
  return publicQuery(async (db) => {
    const query = z.enum(publicationLists).safeParse(request.nextUrl.searchParams.get("list") ?? "posts");
    if (!query.success) throw new SocialFailure(400, "INVALID_LIST", "Unknown profile publication list.");
    const cursor = request.nextUrl.searchParams.get("cursor");
    const profile = await findPublicProfile(db, (await params).handle);
    if (!profile) throw new SocialFailure(404, "PROFILE_NOT_FOUND", "No public profile has this username.");
    const viewer = await optionalViewer(db);
    return query.data === "reposts" ? activityPage(db, { repostsBy: profile.id, viewer, cursor: decodeActivityCursor(cursor) })
      : profilePublications(db, profile.id, query.data, decodeCursor(cursor), viewer);
  });
}
