import type { NextRequest } from "next/server";
import { privateGraph } from "@/lib/social-graph/http";
import { activityPage, decodeActivityCursor } from "@/lib/social-graph/timeline";

export function GET(request: NextRequest) {
  return privateGraph(request, false, (db, _userId, viewer) => viewer
    ? activityPage(db, { followedBy: viewer, viewer, cursor: decodeActivityCursor(request.nextUrl.searchParams.get("cursor")) })
    : Promise.resolve({ items: [], nextCursor: null }));
}
