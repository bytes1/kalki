import type { NextRequest } from "next/server";
import { missingPublication } from "@/lib/publications/http";
import { publicId } from "@/lib/social-signing/validation";
import { privateGraph } from "@/lib/social-graph/http";
import { setBookmark } from "@/lib/social-graph/preferences";

type Context = { params: Promise<{ id: string }> };
function set(request: NextRequest, { params }: Context, active: boolean) {
  return privateGraph(request, true, async (db, userId) => {
    const id = publicId.safeParse((await params).id);
    if (!id.success) throw missingPublication();
    return setBookmark(db, userId, id.data, active);
  });
}
export function PUT(request: NextRequest, context: Context) { return set(request, context, true); }
export function DELETE(request: NextRequest, context: Context) { return set(request, context, false); }
