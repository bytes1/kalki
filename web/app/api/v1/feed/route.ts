import type { NextRequest } from "next/server";
import { decodeCursor } from "@/lib/publications/cursor";
import { publicQuery } from "@/lib/publications/http";
import { publicFeed } from "@/lib/publications/queries";
import { optionalViewer } from "@/lib/social-graph/http";

export function GET(request: NextRequest) {
  return publicQuery(async (db) => publicFeed(db, decodeCursor(request.nextUrl.searchParams.get("cursor")), await optionalViewer(db)));
}
