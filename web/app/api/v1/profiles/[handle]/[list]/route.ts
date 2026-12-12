import type { NextRequest } from "next/server";
import { publicQuery } from "@/lib/publications/http";
import { decodeCursor } from "@/lib/publications/cursor";
import { optionalViewer } from "@/lib/social-graph/http";
import { listConnections, profileGraph } from "@/lib/social-graph/queries";
import { findPublicProfile, SocialFailure } from "@/lib/social-signing/service";

export function GET(request: NextRequest, { params }: { params: Promise<{ handle: string; list: string }> }) {
  return publicQuery(async (db) => {
    const { handle, list } = await params;
    const profile = await findPublicProfile(db, handle);
    if (!profile || !["followers", "following", "graph"].includes(list)) throw new SocialFailure(404, "PROFILE_NOT_FOUND", "No such profile list.");
    const viewer = await optionalViewer(db);
    if (list === "graph") return { graph: await profileGraph(db, profile.id, viewer) };
    return listConnections(db, profile.id, list === "followers", decodeCursor(request.nextUrl.searchParams.get("cursor")), viewer);
  });
}
