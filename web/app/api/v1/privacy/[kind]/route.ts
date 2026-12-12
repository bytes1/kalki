import type { NextRequest } from "next/server";
import { z } from "zod";
import { decodeCursor } from "@/lib/publications/cursor";
import { privateGraph, requireGraphProfile } from "@/lib/social-graph/http";
import { preferences } from "@/lib/social-graph/preferences";
import { SocialFailure } from "@/lib/social-signing/errors";

export function GET(request: NextRequest, { params }: { params: Promise<{ kind: string }> }) {
  return privateGraph(request, false, async (db, _userId, viewer) => {
    const kind = z.enum(["blocks", "mutes"]).safeParse((await params).kind);
    if (!kind.success) throw new SocialFailure(404, "UNKNOWN_PREFERENCE", "No such privacy list.");
    return preferences(db, requireGraphProfile(viewer), kind.data, decodeCursor(request.nextUrl.searchParams.get("cursor")));
  });
}
