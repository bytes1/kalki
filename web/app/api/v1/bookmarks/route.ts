import type { NextRequest } from "next/server";
import { decodeCursor } from "@/lib/publications/cursor";
import { privateGraph } from "@/lib/social-graph/http";
import { listBookmarks } from "@/lib/social-graph/timeline";

export function GET(request: NextRequest) {
  return privateGraph(request, false, (db, userId, viewer) => listBookmarks(db, userId, viewer, decodeCursor(request.nextUrl.searchParams.get("cursor"))));
}
