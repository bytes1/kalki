import type { NextRequest } from "next/server";
import { z } from "zod";
import { privateGraph, requireGraphProfile } from "@/lib/social-graph/http";
import { setPreference } from "@/lib/social-graph/preferences";
import { SocialFailure } from "@/lib/social-signing/errors";
import { publicId } from "@/lib/social-signing/validation";

type Context = { params: Promise<{ kind: string; id: string }> };
const target = z.object({ kind: z.enum(["blocks", "mutes"]), id: publicId });
function set(request: NextRequest, { params }: Context, active: boolean) {
  return privateGraph(request, true, async (db, _userId, viewer) => {
    const selected = target.safeParse(await params);
    if (!selected.success) throw new SocialFailure(404, "UNKNOWN_PREFERENCE", "No such privacy target.");
    return setPreference(db, requireGraphProfile(viewer), selected.data.kind, selected.data.id, active);
  });
}
export function PUT(request: NextRequest, context: Context) { return set(request, context, true); }
export function DELETE(request: NextRequest, context: Context) { return set(request, context, false); }
